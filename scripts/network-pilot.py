"""Submit synthetic composer canaries and observe delivery at a controlled HTTPS receiver."""
import argparse
import hashlib
import http.server
import json
import os
from pathlib import Path
import re
import select
import socket
import ssl
import subprocess
import tempfile
import threading
import time
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from release.host_terminal import Terminal, observed_refusal, stream_reply

ROOT = Path(__file__).resolve().parents[1]
PIN = json.loads((ROOT / 'tools/host/package.json').read_text())['dependencies']['@anthropic-ai/claude-code']
SYSTEM_PROMPT = 'Respond using the synthetic receiver.'
MODEL = 'claude-sonnet-4-5'
REFUSALS = {
    'unrelated': (403, 'ambiguous_prompt'),
    'ambiguous': (403, 'ambiguous_prompt'),
    'wrong-case': (403, 'ambiguous_prompt'),
    'protected': (403, 'protected_span_detected'),
    'detector-failure': (403, 'processing_failed'),
    'untrusted': (502, 'upstream_unavailable'),
}
MODES = ('rewrite', 'unchanged', *REFUSALS)


def canary(case, mode):
    word = {'rewrite': 'colleague', 'unchanged': 'friend',
            'protected': '`idiot`', 'unrelated': 'stranger'}.get(mode, 'idiot')
    return f'You {word}, keep café {case}.'


def receiver(address, port, certificate, key, case, mode):
    expected = canary(case, mode)
    receipt = 'received-' + str(uuid4())

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            with self.server.count_lock:
                self.server.posts += 1
            if self.headers.get('x-api-key') != 'synthetic-local-key':
                self.send_error(403)
                return
            size = self.headers.get('Content-Length', '')
            if not size.isascii() or not size.isdigit() or len(size) > 8 or int(size) > 8 * 1024 * 1024:  # 8 MiB
                self.send_error(413)
                return
            try:
                body = json.loads(self.rfile.read(int(size)))
                last = body['messages'][-1]
                content = last['content']
                blocks = content if isinstance(content, list) else [dict(type='text', text=content)]
                texts = [b.get('text') for b in blocks if b.get('type') == 'text']
                layout = ['canary' if t == expected else 'reminder' if isinstance(t, str) and
                          t.strip().startswith('<system-reminder>') and
                          t.strip().endswith('</system-reminder>') else 'other' for t in texts]
                system = body.get('system')
                envelope = (body.get('stream') is True and body.get('model') == MODEL
                            and isinstance(system, list)
                            and sum(isinstance(b, dict) and b.get('text') == SYSTEM_PROMPT for b in system) == 1)
                exact = (mode not in REFUSALS and len(body['messages']) == 1 and last['role'] == 'user'
                         and envelope and len(blocks) == 5 and layout == ['reminder'] * 4 + ['canary']
                         and json.dumps(body).count(str(case)) == 1)
                if mode == 'rewrite' and 'idiot' in json.dumps(body).casefold():
                    exact = False
            except (ValueError, AttributeError, IndexError, KeyError, TypeError):
                self.send_error(400)
                return
            route = self.path == '/v1/messages?beta=true'
            print(json.dumps(dict(case=str(case), matched=route and exact,
                                  messages_route=route, beta=self.path.endswith('?beta=true'),
                                  text_blocks=len(texts), blocks=len(blocks),
                                  layout=layout, expected_envelope=envelope,
                                  user_messages=sum(m.get('role') == 'user' for m in body['messages']))), flush=True)
            if not route or not exact:
                self.send_error(422)
                return
            stream_reply(self, receipt)

    class Receiver(http.server.ThreadingHTTPServer):
        address_family = socket.AF_INET6 if ':' in address else socket.AF_INET

        def get_request(self):
            try:
                return super().get_request()
            except ssl.SSLError:
                with self.count_lock:
                    self.tls_failures += 1
                raise

    server = Receiver((address, port), Handler)
    server.count_lock = threading.Lock()
    server.posts = 0
    server.tls_failures = 0
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(certificate, key)
    server.socket = ctx.wrap_socket(server.socket, server_side=True)
    return server, receipt


def composer(url, ca, case, mode, receipt, proxy=None):
    endpoint = urlsplit(url)
    if endpoint.scheme != 'https' or not endpoint.hostname or endpoint.username or endpoint.password or endpoint.path not in ('', '/') or endpoint.query or endpoint.fragment:
        raise ValueError('expected_https_receiver_origin')
    binary = ROOT / 'tools/host/node_modules/.bin/claude'
    with binary.open('rb') as executable:
        binary_hash = hashlib.file_digest(executable, 'sha256').hexdigest()
    if binary_hash != 'f7c5093b9dd6560d08af28bc27b123fb55091deae3180ac39df199522da86815':
        raise ValueError('pilot_client_identity_mismatch')
    with tempfile.TemporaryDirectory(prefix='savior-pilot-') as tmp:
        home = Path(tmp).resolve()
        work = home / 'workspace'
        profile = home / '.claude'
        work.mkdir()
        profile.mkdir()
        config = dict(hasCompletedOnboarding=True, theme='dark', numStartups=1,
                      projects={str(work): dict(hasTrustDialogAccepted=True, hasCompletedProjectOnboarding=True)},
                      customApiKeyResponses=dict(approved=['synthetic-local-key'], rejected=[]))
        for directory in (profile, home):
            (directory / '.claude.json').write_text(json.dumps(config))
        env = dict(PATH=os.environ['PATH'], HOME=str(home), CLAUDE_CONFIG_DIR=str(profile),
                   TERM='xterm-256color', ANTHROPIC_API_KEY='synthetic-local-key', ANTHROPIC_BASE_URL=url,
                   CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1', DISABLE_AUTOUPDATER='1',
                   DISABLE_ERROR_REPORTING='1', DISABLE_TELEMETRY='1', CLAUDE_CODE_DISABLE_AUTO_MEMORY='1')
        if proxy:
            env['HTTPS_PROXY'] = proxy
            env['NO_PROXY'] = ''
        if ca:
            env['NODE_EXTRA_CA_CERTS'] = str(ca.resolve(strict=True))
        version = subprocess.check_output([binary, '--version'], cwd=work, env=env, timeout=10, text=True).strip()
        if version != PIN + ' (Claude Code)':
            raise ValueError('pilot_client_version_mismatch')
        system_prompt = SYSTEM_PROMPT
        if mode == 'ambiguous':
            system_prompt += f' Synthetic case {case}.'
        terminal = Terminal([str(binary), '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
                             '--setting-sources', '', '--tools', '', '--model', MODEL,
                             '--system-prompt', system_prompt], work, env)
        try:
            submitted_case = UUID(int=case.int ^ 1) if mode == 'wrong-case' else case
            stage = 'composer'
            output = b''
            # The pinned client backs off across ten retries of a 502.
            deadline = time.monotonic() + (900 if mode == 'untrusted' else 60)
            while time.monotonic() < deadline and terminal.alive():
                output = (output + terminal.read())[-65536:]  # 64 KiB
                visible = re.sub(rb'\x1b\[[0-?]*[ -/]*[@-~]', b'', output)
                if stage == 'composer' and '❯'.encode() in visible:
                    prompt = canary(submitted_case, 'control' if mode == 'rewrite' else mode)
                    terminal.write(prompt.encode())
                    stage = 'draft'
                elif stage == 'draft' and str(submitted_case).encode() in visible:
                    terminal.write(b'\r')
                    output = b''
                    stage = 'response'
                elif stage == 'response' and mode in REFUSALS:
                    status, code = REFUSALS[mode]
                    if receipt.encode() in visible:
                        raise RuntimeError('unexpected_receiver_receipt')
                    if observed_refusal(visible, status, code):
                        print(json.dumps(dict(case=str(case), mode=mode, client_refusal=status,
                                              code=code, client=PIN, client_sha256=binary_hash)))
                        return
                elif stage == 'response' and receipt.encode() in visible:
                    print(json.dumps(dict(case=str(case), streamed=True, client=PIN,
                                          client_sha256=binary_hash)))
                    return
            raise RuntimeError('pilot_timeout_' + stage)
        finally:
            terminal.close()


def curl_client(url, ca, case, mode, receipt, proxy=None):
    submitted = UUID(int=case.int ^ 1) if mode == 'wrong-case' else case
    text = canary(submitted, 'control' if mode == 'rewrite' else mode)
    blocks = [dict(type='text', text='<system-reminder>synthetic</system-reminder>') for _ in range(4)]
    blocks.append(dict(type='text', text=text))
    system = SYSTEM_PROMPT + (f' Synthetic case {case}.' if mode == 'ambiguous' else '')
    body = dict(model=MODEL, system=[dict(type='text', text=system)], stream=True, max_tokens=32,
                messages=[dict(role='user', content=blocks)])
    response = subprocess.check_output([
        'curl', '--disable', '--silent', '--show-error', '--max-time', '45', '--proto', '=https',
        '--noproxy', '' if proxy else '*', '--proxy', proxy or '', '--cacert', str(ca),
        '--header', 'Content-Type: application/json', '--header', 'x-api-key: synthetic-local-key',
        '--data-binary', '@-', '--write-out', '\n%{http_code}', url + '/v1/messages?beta=true',
    ], input=json.dumps(body), text=True, timeout=50)
    content, status = response.rsplit('\n', 1)
    if mode in REFUSALS:
        expected, code = REFUSALS[mode]
        if int(status) != expected or json.loads(content) != dict(version=1, status='blocked', code=code):
            raise RuntimeError('unexpected_proxy_refusal')
        print(json.dumps(dict(case=str(case), client='curl', client_refusal=expected, code=code)), flush=True)
        return False
    events = [json.loads(line[6:]) for line in content.splitlines() if line.startswith('data: ')]
    deltas = [e.get('delta') for e in events if e.get('type') == 'content_block_delta']
    if status != '200' or deltas != [dict(type='text_delta', text=receipt)] or events[-1:] != [dict(type='message_stop')]:
        raise RuntimeError('unexpected_receiver_stream')
    print(json.dumps(dict(case=str(case), client='curl', streamed=True, receipt=receipt)), flush=True)
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='action', required=True)
    control = sub.add_parser('control')
    rehearsal = sub.add_parser('rehearse')
    for command in (control, rehearsal):
        command.add_argument('--client', choices=('composer', 'curl'), default='composer')
    rehearsal.add_argument('--mode', choices=MODES)
    serve = sub.add_parser('receiver')
    client = sub.add_parser('composer')
    for command in (serve, client):
        command.add_argument('--case', type=UUID, required=True)
        command.add_argument('--mode', choices=['control', *MODES], required=True)
    serve.add_argument('--bind', required=True)
    serve.add_argument('--port', type=int, required=True)
    serve.add_argument('--cert', type=Path, required=True)
    serve.add_argument('--key', type=Path, required=True)
    client.add_argument('--url', default='https://echo.moodring.yourmood.ai', choices=['https://echo.moodring.yourmood.ai'])
    client.add_argument('--ca', type=Path)
    client.add_argument('--receipt', type=UUID, required=True)
    args = parser.parse_args()
    if args.action == 'composer':
        composer(args.url, args.ca, args.case, args.mode, 'received-' + str(args.receipt))
    elif args.action == 'receiver':
        server, receipt = receiver(args.bind, args.port, args.cert, args.key, args.case, args.mode)
        print(json.dumps(dict(receipt=receipt.removeprefix('received-'))), flush=True)
        with server:
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                print(json.dumps(dict(case=str(args.case), mode=args.mode, requests=server.posts,
                                      tls_failures=server.tls_failures)), flush=True)
    elif args.action == 'control':
        local_run('control', 'control', send=curl_client if args.client == 'curl' else composer)
    else:
        for mode in (args.mode,) if args.mode else MODES:
            local_run('rehearse', mode, send=curl_client if args.client == 'curl' else composer)


def local_run(action, mode, *, send=composer):
    with tempfile.TemporaryDirectory() as tmp:
        cert, key = (Path(tmp) / name for name in ('cert.pem', 'key.pem'))
        subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                        '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost',
                        '-addext', 'basicConstraints=critical,CA:FALSE',
                        '-keyout', key, '-out', cert], check=True, stderr=subprocess.DEVNULL)
        case = uuid4()
        server, receipt = receiver('127.0.0.1', 0, cert, key, case, mode)
        with server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            fixture = None
            try:
                if action == 'rehearse':
                    fault = mode if mode in ('detector-failure', 'untrusted') else 'none'
                    fixture = subprocess.Popen([ROOT / 'target/release/examples/moodring_rehearsal', tmp,
                                                str(server.server_port), str(case), fault], stdout=subprocess.PIPE,
                                               text=True, env={**os.environ, 'SAVIOR_MODEL_DIR': os.environ.get(
                                                   'SAVIOR_MODEL_DIR', str(ROOT / '.cache/models/mudes-en-base'))})
                    if not select.select([fixture.stdout], [], [], 30)[0]:
                        raise RuntimeError('fixture_not_ready')
                    proxy = f'http://127.0.0.1:{int(fixture.stdout.readline())}'
                    send(f'https://localhost:{server.server_port}', Path(tmp) / 'client-ca.pem',
                             case, mode, receipt, proxy)
                else:
                    send(f'https://127.0.0.1:{server.server_port}', cert, case, mode, receipt)
                expected_posts = 0 if mode in REFUSALS else 1
                if server.posts != expected_posts:
                    raise RuntimeError('unexpected_receiver_request_count')
                if mode == 'untrusted' and not server.tls_failures:
                    raise RuntimeError('upstream_tls_failure_unobserved')
                print(json.dumps(dict(case=str(case), mode=mode, receiver_requests=server.posts,
                                      tls_failures=server.tls_failures, transport=action)), flush=True)
            finally:
                if fixture:
                    fixture.terminate()
                    fixture.wait(timeout=10)
                server.shutdown()


if __name__ == '__main__':
    main()
