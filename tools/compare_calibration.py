#!/usr/bin/env python3
"""Re-evaluate fixed observations, rules and declared loadout uncertainties.

The same observations, run counts and seed ranges are used in every comparison.
This report never searches for a parameter value that minimizes the error.
"""
import argparse
from copy import deepcopy
import json
from pathlib import Path
import statistics
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'examples/observed-set.json'
BINARY = ROOT / 'target/release/jcc-s19-sim'
METRICS = ('mean_brier', 'damage_mae', 'duration_mae_ms', 'first_cast_mae_ms',
           'first_attack_target_probability')


def evaluate(binary, study):
    result = subprocess.run(
        [binary.resolve(), 'evaluate-set', '-'], input=json.dumps(study).encode(),
        stdout=subprocess.PIPE, check=True,
    )
    return json.loads(result.stdout)


def isolate_cases(study, profile):
    copy = deepcopy(study)
    for row in copy['cases']:
        request = row['payload']['request']
        request.pop('version', None)
        request['profile'] = profile
        if profile != 'jcc-19.4':
            request.pop('kennen_block', None)
    return copy


def summarize(report):
    result = {key: report[key] for key in ('total_runs', *METRICS)}
    if 'health_mae_pp' in report:
        result['health_mae_pp'] = report['health_mae_pp']
    if 'health_match_mae_pp' in report:
        result['health_match_mae_pp'] = report['health_match_mae_pp']
    if 'comparison' in report:
        result['comparison'] = report['comparison']
    result['rounds'] = []
    for case in report['results']:
        errors = [u['damage_error'] for u in case['units'] if u['damage_error'] is not None]
        item = {
            'name': case['name'], 'first_seed': case['first_seed'], 'runs': case['runs'],
            'board_win_rate': case['board_win_rate'], 'duration_error_ms': case['duration_error_ms'],
            'damage_mae': statistics.mean(map(abs, errors)) if errors else None,
            'damage_errors': {u['actor']: u['damage_error'] for u in case['units']
                              if u['damage_error'] is not None},
        }
        if case.get('health'):
            points = case['health']
            item['health_mae_pp'] = statistics.mean(abs(p['error_pp']) for p in points)
            item['largest_gap'] = max(points, key=lambda p: abs(p['error_pp']))
            item['health_by_actor'] = {}
            for actor in sorted({p['actor'] for p in points}):
                readings = [p for p in points if p['actor'] == actor]
                item['health_by_actor'][actor] = {
                    'count': len(readings),
                    'mae_pp': statistics.mean(abs(p['error_pp']) for p in readings),
                    'largest_gap': max(readings, key=lambda p: abs(p['error_pp'])),
                }
            item['health'] = points
        if 'majority' in case:
            item['majority'] = case['majority']
        result['rounds'].append(item)
    return result


def uncertain_equipment(binary, base):
    # The opponent's first slot becomes visible after combat starts. Keep
    # every plausible component separate from the opening-only forecast.
    holder = base['payload']['request']['opponent'][0]
    if (holder['hero'], holder['at']) != ('凯隐', 'D1'):
        raise ValueError('Expected the 12/12 2-1 case for the gear sensitivity analysis')
    items = json.loads((ROOT / 'data/catalog.json').read_text(encoding='utf-8'))['items']
    variants = []
    for part in [None] + [it for it in items if 1000 < it['id'] < 2000]:
        row = deepcopy(base)
        row['name'] = part['name'] if part else '只用开战时可见装备'
        if part:
            row['payload']['request']['opponent'][0]['timed_items'] = [
                {'at_ms': 333, 'item': part['id']}
            ]
        variants.append(row)
    report = evaluate(binary, {'cases': variants})
    rows = summarize(report)['rounds']
    actors = base['payload']['actual']['units']
    changes = {}
    for u in actors:
        if u.get('damage') is None:
            continue
        values = [r['damage_errors'][u['actor']] + u['damage'] for r in rows]
        changes[u['actor']] = {
            'unit': base['payload']['request']['board'][u['actor']]['hero'],
            'min': min(values), 'max': max(values), 'range': max(values) - min(values)
        }
    return {'assumption': '12月12日 2-1 · 敌方 D1 在开战后约 333 ms 出现装备，未模拟末尾的第二件',
            'predicted_damage': changes, 'scenarios': rows}


def timed_sensitivity(binary, base):
    """One observation, fixed seeds. Report all scenarios, never pool them as matches."""
    trials = []
    for cell in ('D6', 'C6'):
        for star, channel, label in [
            (False, False, '默认'), (True, False, '按分星说明'),
            (False, True, '连续音符只挡一次'), (True, True, '两项都开启')
        ]:
            row = deepcopy(base)
            row['name'] = f'{cell} · {label}'
            request = row['payload']['request']
            request['opponent'][1]['at'] = cell
            request['kennen_block'] = {
                'use_star_tooltip': star, 'share_seraphine_channel': channel,
            }
            trials.append(row)
    # Check the same block hypotheses with the second item omitted. This is
    # a controlled missing-input experiment, not an alternative set of labels.
    for trial in trials[:4]:
        row = deepcopy(trial)
        row['name'] += ' · 漏记斗篷'
        del row['payload']['request']['board'][0]['timed_items']
        trials.append(row)
    # Keep a forecast with no knowledge of either item alongside the
    # reconstruction and near-boundary timing variants.
    for bow, cloak, label in [
        (None, None, '只用开战时可见装备'),
        (None, 12500, '只补斗篷'),
        (1250, 12500, '反曲弓 1250 ms'),
        (1750, 12500, '反曲弓 1750 ms'),
        (1500, 12250, '斗篷 12250 ms'),
        (1500, 12750, '斗篷 12750 ms'),
    ]:
        row = deepcopy(base)
        row['name'] = f'D6 · {label}'
        for holder, at in zip(row['payload']['request']['board'], [cloak, bow]):
            if at:
                holder['timed_items'][0]['at_ms'] = at
            else:
                del holder['timed_items']
        trials.append(row)
    return {
        'assumption': '12月6日 2-1 · 单场事后复盘，改变吉格斯格位、格挡解释或穿装时刻',
        'scenarios': summarize(evaluate(binary, {'cases': trials}))['rounds'],
    }


def isolated_checks(binary):
    # Controlled tests exercise corrected paths that never occur in the
    # reconstructed openings. They have no labels and do not enter any score.
    checks = {}
    for name, unit, star, gear, at in [
        ('三星烬攻速', '烬', 3, [], 'D4'),
        ('蒙多医生治疗', '蒙多医生', 1, ['大天使之杖'], 'A4'),
        ('摇滚恶魔纹章', '芸阿娜', 3, ['摇滚恶魔纹章'], 'D4'),
    ]:
        request = {
            'profile': 'jcc-19.4', 'seed': 0, 'round': '4-1',
            'board': [{'hero': unit, 'star': star, 'items': gear, 'at': at}],
            'opponent': [{'hero': '布隆', 'star': 2, 'at': 'A4'},
                         {'hero': '烬', 'star': 2, 'at': 'D4'}],
        }
        result = json.loads(subprocess.check_output(
            [binary.resolve(), 'sample', '-', '128'], input=json.dumps(request).encode()
        ))
        checks[name] = {
            'request': request, 'runs': result['runs'],
            'mean_damage': result['mean_damage_by_actor'][0],
            'mean_duration_ms': result['mean_duration_ms'],
            'board_wins': result['totals']['board_wins'],
        }
    return checks


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--binary', type=Path, default=BINARY)
    parser.add_argument('--set', type=Path, default=SOURCE, dest='source')
    parser.add_argument('--reference', type=Path, help='optional older binary with evaluate-set')
    args = parser.parse_args()
    cases = json.loads(args.source.read_text(encoding='utf-8'))
    study = isolate_cases(cases, 'jcc-19.4')
    current = evaluate(args.binary, study)
    results = {
        'schema': 'jcc-calibration-check/1',
        'cases': len(cases['cases']), 'jcc-19.4': summarize(current),
        'tft-19.1c': summarize(evaluate(args.binary, isolate_cases(cases, 'tft-19.1c'))),
    }
    if args.reference:
        # The previous binary predates support for health measurements.
        # Exclude them on *both* sides and compare all other outputs.
        common = deepcopy(study)
        for row in common['cases']:
            row['payload']['actual'].pop('health', None)
        old = evaluate(args.reference, common)
        results['reference'] = summarize(old)
        shared = evaluate(args.binary, common)
        results['reference_excludes_health'] = common != study
        if 'comparison' not in old:
            shared.pop('comparison', None)
            for row in shared['results']:
                row.pop('majority', None)
        results['same_as_reference'] = old == shared
    if args.source.resolve() == SOURCE.resolve():
        results['unlabelled_checks'] = {'current': isolated_checks(args.binary)}
        if args.reference:
            results['unlabelled_checks']['reference'] = isolated_checks(args.reference)
        results['sensitivity'] = uncertain_equipment(args.binary, study['cases'][0])
        extra = {'name': '12月6日 2-1 中途穿装',
                 'payload': json.loads((ROOT / 'examples/observed-timed.json').read_bytes())}
        combined = {'cases': [*study['cases'], extra]}
        results['including_post_match'] = {
            profile: summarize(evaluate(args.binary, isolate_cases(combined, profile)))
            for profile in ('jcc-19.4', 'tft-19.1c')
        }
        results['timed_sensitivity'] = timed_sensitivity(args.binary, extra)
    print(json.dumps(results, ensure_ascii=False, indent=2, allow_nan=False))


if __name__ == '__main__':
    main()
