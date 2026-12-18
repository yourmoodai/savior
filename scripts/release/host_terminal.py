"""Terminal and synthetic streaming response shared by installed-client fixtures."""
import json
import os
import queue
import signal
import struct
import subprocess
import threading

from .host_fixture import close_windows_terminal

class Terminal:
    def __init__(self, argv, cwd, env):
        self.messages = queue.Queue()
        if os.name == 'nt':
            from winpty import PtyProcess
            self.process = PtyProcess.spawn(argv, cwd=str(cwd), env=env, dimensions=(50,160))
            self.master = None
        else:
            import fcntl, pty, termios
            self.master, slave = pty.openpty()
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH',50,160,0,0))
            self.process = subprocess.Popen(argv,cwd=cwd,env=env,stdin=slave,stdout=slave,stderr=slave,start_new_session=True)
            os.close(slave)
        def read():
            try:
                while True:
                    data = self.process.read(65536).encode() if self.master is None else os.read(self.master,65536)
                    if not data: break
                    self.messages.put(data)
            except (OSError,EOFError): pass
        threading.Thread(target=read,daemon=True).start()
    def read(self):
        try: return self.messages.get(timeout=0.1)
        except queue.Empty: return b''
    def write(self,data):
        if self.master is None: self.process.write(data.decode())
        else: os.write(self.master,data)
    def alive(self):
        return self.process.isalive() if self.master is None else self.process.poll() is None
    def close(self):
        if self.master is None:
            close_windows_terminal(self.process)
        else:
            if self.process.poll() is None:
                self.process.terminate()
                try: self.process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    self.process.kill();self.process.wait(timeout=3)
            try:
                os.killpg(self.process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            # Darwin can block close while the reader holds a pending PTY read.
            os.close(self.master)

def stream_reply(handler, reply="synthetic response"):
    message = {"id": "msg_synthetic", "type": "message", "role": "assistant", "model": "claude-sonnet-4-5", "content": [], "stop_reason": None, "stop_sequence": None, "usage": {"input_tokens": 20, "output_tokens": 1}}
    events = [
        {"type": "message_start", "message": message},
        {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
        {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": reply}},
        {"type": "content_block_stop", "index": 0},
        {"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 2}},
        {"type": "message_stop"},
    ]
    frames = [("event: " + event["type"] + "\ndata: " + json.dumps(event) + "\n\n").encode()
              for event in events]
    handler.send_response(200)
    handler.send_header("Content-Type", "text/event-stream")
    handler.send_header("Content-Length", str(sum(map(len, frames))))
    handler.end_headers()
    for frame in frames:
        handler.wfile.write(frame)
    handler.wfile.flush()


def observed_refusal(visible, status, code):
    prefix = f'API Error: {status} '.encode()
    for segment in visible.split(prefix)[1:]:
        message = segment.decode(errors='replace')
        try:
            result, end = json.JSONDecoder().raw_decode(message)
        except ValueError:
            continue
        # Only the final 502 from the pinned client includes this explanation.
        if status == 502 and not message[end:].startswith('. This is a server-side issue'):
            continue
        if isinstance(result, dict) and (result.get('version'), result.get('status'), result.get('code')) == (1, 'blocked', code):
            return True
    return False
