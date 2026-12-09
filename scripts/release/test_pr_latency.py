import unittest
from unittest.mock import patch

from pr_latency import measure, summarize


class LatencyTests(unittest.TestCase):
    def test_budget_stop_green_workflow_is_an_unfinished_pr(self):
        base, head = 'b' * 40, 'a' * 40
        run = dict(id=8, html_url='https://github.com/example/r/actions/runs/8',
                   created_at='2026-12-01T00:01:00Z', display_title=f'pr validation #7 {head} {base}')
        preflight = dict(id=6, created_at='2026-12-01T00:00:00Z',
                         pull_requests=[dict(number=7, base=dict(sha=base), head=dict(sha=head))])
        statuses = [dict(id=1, context='pr readiness', target_url=run['html_url']+'/attempts/1',
                         state='pending', created_at='2026-12-01T00:02:00Z')]

        def read(path, field=None):
            if 'pr-preflight.yml' in path:
                return [preflight]
            if 'pr-validation.yml' in path:
                return [run]
            if '/statuses?' in path:
                return statuses
            return []

        with patch('pr_latency.pages', side_effect=read):
            pending = measure('example/r', '7', head, base, 'metadata')
            statuses.append(dict(statuses[0], id=2, state='success', created_at='2026-12-01T00:03:00Z'))
            green = measure('example/r', '7', head, base, 'metadata')
            invalidation = dict(statuses[0], id=3, target_url='https://github.com/example/r/pull/7')
            statuses.append(invalidation)
            self.assertEqual(measure('example/r', '7', head, base, 'metadata')['state'], 'pending')
            statuses[2:] = [dict(statuses[0], id=3, target_url='https://github.com/example/r/actions/runs/99'),
                            dict(invalidation, id=4)]
            self.assertEqual(measure('example/r', '7', head, base, 'metadata')['state'], 'success')
        self.assertIsNone(pending['seconds_to_green'])
        self.assertEqual(green['seconds_to_green'], 180)
        group = summarize([pending, green])['metadata']
        self.assertEqual((group['pending'], group['green'], group['median_seconds']), (1, 1, 180))
