import subprocess
import unittest

from readiness import inventory


class ReadinessTests(unittest.TestCase):
    def test_inventory_never_turns_configuration_into_release_qualification(self):
        calls = []

        def api(endpoint):
            calls.append(endpoint)
            if endpoint.endswith('/commits/main'):
                return {'sha': 'a' * 40}
            if endpoint.endswith('/permissions/workflow'):
                return {'default_workflow_permissions': 'read', 'can_approve_pull_request_reviews': True}
            if 'variables?' in endpoint:
                return {'total_count': 1, 'variables': [{'name': 'SAVIOR_RELEASE_PUBLIC_KEY', 'value': 'public'}]}
            if 'secrets?' in endpoint:
                return {'secrets': []}
            if '/environments/' in endpoint:
                return {'protection_rules': [{'type': 'required_reviewers', 'reviewers': ['maintainer']}]}
            return {'enabled': True}

        report = inventory('example/repo', api)
        self.assertFalse(report['ready'])
        self.assertEqual(report['main'], 'a' * 40)
        self.assertTrue(any(check['status'] == 'missing' for check in report['checks']))
        self.assertTrue(any(check['status'] == 'unverified' for check in report['checks']))
        self.assertTrue(all('/secrets/' not in endpoint for endpoint in calls))

    def test_failed_inventory_is_unknown_and_does_not_hide_independent_results(self):
        def api(endpoint):
            if endpoint.endswith('/commits/main'):
                return {'sha': 'a' * 40}
            raise subprocess.CalledProcessError(1, 'gh')
        report = inventory('example/repo', api)
        self.assertEqual(report['main'], 'a' * 40)
        self.assertFalse(report['ready'])
        self.assertTrue(any(check['status'] == 'unknown' for check in report['checks']))
