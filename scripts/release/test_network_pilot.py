import unittest

from scripts.release.host_terminal import observed_refusal


class PilotResponseTests(unittest.TestCase):
    def test_requires_gateway_refusal_in_the_client_response(self):
        case = b'You stranger, keep cafe 00000000-0403-4000-8000-000000000001.'
        body = b'{"code":"ambiguous_prompt","status":"blocked","version":1}'
        self.assertFalse(observed_refusal(case, 403, 'ambiguous_prompt'))
        self.assertFalse(observed_refusal(b'API Error: 403 forbidden', 403, 'ambiguous_prompt'))
        self.assertFalse(observed_refusal(b'API Error: 403 ' + body, 403, 'protected_span_detected'))
        self.assertTrue(observed_refusal(b'API Error: 403 ' + body, 403, 'ambiguous_prompt'))
        retry = b'API Error: 502 {"status":"blocked","code":"upstream_unavailable","version":1}'
        self.assertFalse(observed_refusal(retry + b' retrying in 3s', 502, 'upstream_unavailable'))
        self.assertTrue(observed_refusal(retry + b'. This is a server-side issue', 502, 'upstream_unavailable'))
