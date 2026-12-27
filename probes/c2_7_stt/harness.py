# SPDX-License-Identifier: AGPL-3.0-or-later
"""Disconnected C2-7 probe 0.1.8. Default CLI is a pure JSON plan.

No SSH, install, service access, scheduling or inference on the host. The only
live adapter is constructed after the explicit CLI approval/quiet-window gate.
"""
import argparse
import json
import os
import re
import select
import signal
import stat
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path
from policy import (APPROVAL, MODEL_VOLUME, REPOSITORY, FIXTURE_HASH, IMAGE, LABEL, MODEL_ROOT, PYTHON, RAM,
                    REVISION, Refused, cgroup_limits, contained_repository,
                    create_args, host_capacity, numeric_result, require,
                    IMAGE_ENV, PROBE_ENV, verify_environment)

VERSION = '0.1.8'


def acquire_session_lock():
    # Stable inode: never unlink a flock file (that permits split-lock races).
    import fcntl
    fd = os.open('/run/lock/c2-7-stt-probe.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        value = os.fstat(fd)
        require(stat.S_ISREG(value.st_mode) and value.st_uid == 0 and value.st_nlink == 1)
        require(stat.S_IMODE(value.st_mode) == 0o600)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return fd
    except BaseException:
        os.close(fd)
        raise


def plan():
    return {'version': VERSION, 'mode': 'dry_run', 'image': IMAGE, 'snapshot': REVISION,
            'fixture': 'zero_pcm_s16le_mono_16000hz_2s_64000bytes',
            'fixture_sha256': FIXTURE_HASH, 'attempts_max': 2, 'attempt_seconds': 90,
            'session_seconds': 300, 'execution_authorized': False}


# Diagnostics of the latest CLI call (exit code and a reason from a closed set); never
# changes control flow. Raw stderr is read (at most 4 KiB), classified and discarded: it can
# carry host paths and is never stored or written to metrics.
STDERR_REASONS = (
    ('permission_denied', re.compile(r'permission denied|operation not permitted', re.I)),
    ('invalid_mount', re.compile(r'invalid mount|mount source|propagation|bind-recursive|volume-subpath|--mount', re.I)),
    ('no_such_object', re.compile(r'no such (container|image|volume|object)|not found', re.I)),
    ('oci_runtime', re.compile(r'oci runtime|runc|container_linux|exec format|executable file', re.I)),
    ('invalid_argument', re.compile(r'invalid (argument|reference format)|unknown (flag|shorthand)|usage:', re.I)),
    ('daemon_error', re.compile(r'error response from daemon|cannot connect|is the docker daemon', re.I)),
)


def classify_stderr(text):
    for reason, pattern in STDERR_REASONS:
        if pattern.search(text):
            return reason
    return 'other' if text.strip() else 'empty'
LAST_COMMAND_DIAGNOSTIC = {}


def bounded_command(argv, deadline, clock=time.monotonic):
    """Linux only: bounded output and wait; stderr kept only as a 4 KiB diagnostic."""
    # Reserve reap inside the shared absolute operation budget, including spawn.
    LAST_COMMAND_DIAGNOSTIC.clear()
    end = min(deadline - .1, clock() + .4)
    require(end > clock())
    proc = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, env={'PATH': '/usr/bin:/bin'},
                            start_new_session=True)
    output = bytearray()
    # Drain stderr through a pipe so only the first 4 KiB is ever held: nothing is
    # written to disk and a noisy child cannot fill it or block on a full pipe.
    errors = bytearray()
    diagnostic = LAST_COMMAND_DIAGNOSTIC
    open_err = [proc.stderr]

    def drain_stderr():
        for stream in list(open_err):
            try:
                data = os.read(stream.fileno(), 65536)
            except BlockingIOError:
                continue
            if not data:
                open_err.remove(stream)
            elif len(errors) < 4096:
                errors.extend(data[:4096 - len(errors)])

    try:
        os.set_blocking(proc.stdout.fileno(), False)
        os.set_blocking(proc.stderr.fileno(), False)
        while True:
            remaining = end - clock()
            require(remaining > 0)
            ready = select.select([proc.stdout, *open_err], [], [], min(.02, remaining))[0]
            if proc.stderr in ready:
                drain_stderr()
            if proc.stdout in ready:
                data = os.read(proc.stdout.fileno(), 65537 - len(output))
                output.extend(data)
                require(len(output) <= 65536)
                if not data and proc.poll() is not None:
                    drain_stderr()
                    require(proc.returncode == 0 and clock() <= end)
                    return output.decode('utf-8')
    finally:
        try:
            if proc.poll() is None:
                proc.kill()  # Exact owned CLI child, never a global process kill.
            try:
                proc.wait(timeout=max(0, min(.1, deadline - clock())))
            except subprocess.TimeoutExpired:
                pass  # Caller retains uncertainty; never successful completion.
        finally:
            # Even poll/kill/wait errors must release the owned pipes. Errors still
            # propagate; closing a descriptor does not prove child termination.
            try:
                try:
                    drain_stderr()
                except Exception:
                    pass
                proc.stdout.close()
            finally:
                try:
                    diagnostic['reason'] = classify_stderr(bytes(errors).decode('utf-8', 'replace'))
                finally:
                    proc.stderr.close()
                diagnostic['returncode'] = proc.returncode
        require(proc.poll() is not None and clock() <= deadline)


class Docker:
    def __init__(self, token, code):
        self.token, self.code = token, str(code)
        self.name = None
        self.ids = set()
        self.groups = {}
        self.image_id = None
        self.create_state = 'never_created'
        self.deadline = None
        self.diag = None
        self.clock = time.monotonic

    def command(self, *args):
        # Pin the local daemon, ignoring DOCKER_HOST/context/config from the shell.
        require(self.deadline is not None and self.clock() < self.deadline)
        try:
            return bounded_command(['/usr/bin/docker', '--config', self.code,
                                    '--host=unix:///var/run/docker.sock', *args],
                                   self.deadline, self.clock)
        except Exception as error:
            self.diag = {'command': args[0], 'error': type(error).__name__,
                         **{k: v for k, v in LAST_COMMAND_DIAGNOSTIC.items()}}
            raise

    def inspect(self, cid):
        require(bool(re.fullmatch('[a-f0-9]{64}', cid)))
        value = json.loads(self.command('inspect', '--type=container', cid))[0]
        require(value['Id'] == cid and value['Config']['Labels'].get(LABEL) == self.token)
        return value

    def capacity(self):
        data = dict(line.split(':', 1) for line in Path('/proc/meminfo').read_text().splitlines())
        host_capacity(int(data['MemAvailable'].split()[0]) * 1024, os.getloadavg()[0])

    def preflight(self):
        require(sys.platform == 'linux' and os.geteuid() == 0)
        self.capacity()
        require({'cpu', 'memory', 'pids'} <= set(Path('/sys/fs/cgroup/cgroup.controllers').read_text().split()))
        contained_repository(MODEL_ROOT)
        image = json.loads(self.command('image', 'inspect', IMAGE))[0]
        require(IMAGE in image['RepoDigests'] and not image['Config'].get('Volumes'))
        verify_environment(image['Config'].get('Env'), IMAGE_ENV)
        self.image_id = image['Id']
        require(bool(re.fullmatch('sha256:[a-f0-9]{64}', self.image_id)))
        info = json.loads(self.command('info', '--format', '{{json .}}'))
        require(info['CgroupVersion'] == '2')
        opts = info['SecurityOptions']
        require(any(x.startswith('name=apparmor') for x in opts))
        require(any(x.startswith('name=seccomp,profile=builtin') for x in opts))
        volume = json.loads(self.command('volume', 'inspect', MODEL_VOLUME))[0]
        require(volume['Name'] == MODEL_VOLUME and volume['Driver'] == 'local' and volume['Scope'] == 'local')
        require(not volume.get('Options') and volume['Mountpoint'] == str(MODEL_ROOT.parent))

    def create(self, number):
        self.name = 'c2-7-' + self.token + '-' + str(number)
        self.create_state = 'uncertain'
        # Never start on a failed/uncertain create. recover_created is cleanup only.
        cid = self.command(*create_args(self.name, self.token, self.code)).strip()
        require(bool(re.fullmatch('[a-f0-9]{64}', cid)))
        self.ids.add(cid)
        self.create_state = 'known'
        self.inspect(cid)
        return cid

    def recover_created(self):
        if self.name is None:
            return None
        value = json.loads(self.command('inspect', '--type=container', self.name))[0]
        cid = value['Id']
        require(value['Name'] == '/' + self.name)
        require(value['Config']['Labels'].get(LABEL) == self.token)
        self.inspect(cid)
        self.ids.add(cid)
        self.create_state = 'known'
        return cid

    def verify_config(self, cid):
        v = self.inspect(cid)
        verify_environment(v['Config'].get('Env'), PROBE_ENV)
        h = v['HostConfig']
        require(v['Image'] == self.image_id and v['Config']['Image'] == IMAGE)
        require(v['Config']['User'] == '65534:1000')
        require(v['Config']['Healthcheck']['Test'] == ['NONE'])
        require(v['Config']['WorkingDir'] == '/tmp')
        require(v['Config']['Entrypoint'] == [PYTHON])
        require(v['Config']['Cmd'] == ['-B', '/probe/worker.py'])
        require(h['NetworkMode'] == 'none' and h['IpcMode'] == 'private')
        require(h['PidMode'] in ('', 'private') and h['CgroupnsMode'] == 'private')
        require(h['ReadonlyRootfs'] and not h['Privileged'])
        require(h['CapDrop'] == ['ALL'] and not h.get('CapAdd') and not h.get('GroupAdd'))
        require(h['SecurityOpt'] in (['no-new-privileges'], ['no-new-privileges=true']))
        # Docker fills AppArmorProfile only at start: '' before start, enforced once running
        # (the second verify_config runs after start and before the model release).
        running = v.get('State', {}).get('Running') is True
        require(v['AppArmorProfile'] == 'docker-default' if running else v['AppArmorProfile'] in ('', 'docker-default'))
        require(h['Memory'] == RAM and h['MemorySwap'] == RAM and h['NanoCpus'] == 2000000000)
        require(h['CpuShares'] == 128 and h['PidsLimit'] == 64)
        require(h['RestartPolicy']['Name'] == 'no' and h['LogConfig']['Type'] == 'none')
        require(not h.get('Devices') and not h.get('DeviceRequests') and not h.get('PortBindings'))
        require(h['ShmSize'] == 1024**2)
        require(h['Tmpfs'] == {'/tmp': 'rw,noexec,nosuid,nodev,size=63m,mode=1777'})
        require(any(u == {'Name': 'core', 'Soft': 0, 'Hard': 0} for u in h['Ulimits']))
        binds = {m['Destination']: m for m in v['Mounts']}
        require(set(binds) == {'/model', '/probe'})
        m = binds['/model']
        require(m['Type'] == 'volume' and m['Name'] == MODEL_VOLUME and not m['RW'])
        require(m.get('Propagation', '') == '')
        # Tie the mounted volume to the host directory preflight checked (MODEL_ROOT).
        require(m.get('Driver') == 'local' and m.get('Source') == str(MODEL_ROOT.parent))
        # Mounts[] does not show the subpath; HostConfig.Mounts does.
        cfg = {x['Target']: x for x in h['Mounts']}
        require(set(cfg) == {'/model', '/probe'} and not h.get('Binds'))
        mc = cfg['/model']
        require(mc['Type'] == 'volume' and mc['Source'] == MODEL_VOLUME and mc['ReadOnly'] is True)
        require(mc.get('VolumeOptions') == {'Subpath': REPOSITORY})
        m = binds['/probe']
        require(m['Type'] == 'bind' and m['Source'] == self.code and not m['RW'])
        require(m['Propagation'] == 'rprivate')
        pc = cfg['/probe']
        require(pc['Type'] == 'bind' and pc['Source'] == self.code and pc['ReadOnly'] is True)
        require(pc.get('BindOptions') == {'Propagation': 'rprivate', 'ReadOnlyForceRecursive': True})

    def start(self, cid):
        require(cid in self.ids)
        self.command('start', cid)

    def group(self, cid):
        v = self.inspect(cid)
        require(v['State']['Running'] and v['State']['Pid'] > 0)
        pid = v['State']['Pid']
        lines = Path(f'/proc/{pid}/cgroup').read_text().splitlines()
        require(len(lines) == 1 and lines[0].startswith('0::/'))
        path = (Path('/sys/fs/cgroup') / lines[0][4:]).resolve(strict=True)
        require(path.is_relative_to('/sys/fs/cgroup') and path != Path('/sys/fs/cgroup'))
        # Require the full immutable ID in the Docker cgroup component.
        require(any(part in (cid, 'docker-' + cid + '.scope') for part in path.parts))
        self.groups[cid] = path
        cgroup_limits(path)

    def status(self, cid):
        require(cid in self.ids)
        raw = self.command('exec', cid, PYTHON, '-c',
                           "import pathlib; p=pathlib.Path('/tmp/status.json'); print(p.read_text()[:4097] if p.exists() else '{}')")
        require(len(raw) <= 4096)
        v = json.loads(raw)
        if v == {}:
            return 'boot', None
        require(set(v) == {'phase', 'result'})
        require(v['phase'] in ('ready', 'load', 'decode', 'done', 'failed'))
        if v['phase'] == 'done':
            numeric_result(v['result'])
        else:
            require(v['result'] is None)
        return v['phase'], v['result']

    def release(self, cid):
        self.command('exec', cid, PYTHON, '-c', "open('/tmp/go','x').close()")

    def usage(self, cid):
        path = self.groups[cid]
        peak = int((path / 'memory.peak').read_text())
        events = dict(line.split() for line in (path / 'memory.events').read_text().splitlines())
        require(0 <= peak <= RAM)
        return {'peak_memory_bytes': peak, 'oom': int(events['oom_kill']) > 0}

    def kill(self, cid, sig):
        require(cid in self.ids and sig in ('TERM', 'KILL'))
        self.inspect(cid)
        self.command('kill', '--signal=' + sig, cid)

    def stopped_empty(self, cid):
        v = self.inspect(cid)
        if v['State']['Running'] or v['State']['Pid'] != 0:
            return False
        path = self.groups.get(cid)
        if path is None:
            # Only a container proven never started needs no process cgroup.
            return v['State']['Status'] == 'created'
        if not path.exists():
            return True  # Removed cgroup + stopped exact container.
        return (not (path / 'cgroup.procs').read_text().strip() and
                'populated 0' in (path / 'cgroup.events').read_text().splitlines())

    def remove(self, cid):
        require(cid in self.ids and self.stopped_empty(cid))
        self.command('rm', cid)  # No force, no volumes, no prune.
        # A successful daemon listing (not an inspect error) proves absence.
        ids = self.command('ps', '-aq', '--no-trunc', '--filter', 'id=' + cid).split()
        require(cid not in ids)
        self.ids.remove(cid)
        if not self.ids:
            self.create_state = 'absent'


class Session:
    """Policy deadlines propagate through every composed adapter command.

    These are cooperative userspace budgets, not a kernel/daemon watchdog.
    """
    def __init__(self, adapter, alive, clock=time.monotonic, sleep=time.sleep):
        self.a, self.alive, self.clock, self.sleep = adapter, alive, clock, sleep
        self.a.clock = clock
        self.generation = 0
        self.valid = False
        self.blocked = False
        self.until = clock() + 300
        self.stage = None
        self.failure = None

    def call(self, operation, *args, until):
        require(self.clock() < until)
        previous = getattr(self.a, 'deadline', None)
        self.a.deadline = until
        self.stage = operation
        self.a.diag = None
        try:
            value = getattr(self.a, operation)(*args)
            require(self.clock() <= until)
            return value
        except Exception as error:
            self.failure = {'stage': operation, 'error': type(error).__name__,
                            'adapter': getattr(self.a, 'diag', None)}
            raise
        finally:
            self.a.deadline = previous

    def safe_proof(self, cid, until):
        try:
            return self.call('stopped_empty', cid, until=until)
        except Exception:
            return False

    def cleanup(self, cid, hard=None):
        self.valid = False  # Linearize invalidation before any termination I/O.
        self.generation += 1
        began = self.clock()
        hard = min(self.until, hard if hard is not None else began + 6.5)
        kill_by = min(began + 2, hard)
        proof_by = min(began + 5, hard - 1.5)
        try:
            # TERM and KILL each compose inspect + signal: reserve 1s each.
            self.call('kill', cid, 'TERM', until=min(began + 1, kill_by - 1))
        except Exception:
            pass
        proof = False
        grace_end = min(began + 1, kill_by - 1)
        while self.clock() + .5 < grace_end:
            proof = self.safe_proof(cid, grace_end)
            if proof:
                break
            self.sleep(min(.05, max(0, grace_end - .5 - self.clock())))
        if not proof:
            try:
                self.call('kill', cid, 'KILL', until=kill_by)
            except Exception:
                pass
        while not proof and self.clock() + .5 < proof_by:
            proof = self.safe_proof(cid, proof_by)
            if not proof:
                self.sleep(min(.05, max(0, proof_by - .5 - self.clock())))
        if proof:
            try:
                # remove composes a fresh proof, rm, and positive absence (1.5s).
                self.call('remove', cid, until=hard)
                return True, self.clock() - began
            except Exception:
                pass
        self.blocked = True
        return False, self.clock() - began

    def run(self):
        records = []
        self.call('preflight', until=self.until)
        for number in (1, 2):
            if self.blocked or not self.alive() or self.clock() + 96 >= self.until:
                break
            cid = None
            record = {'attempt': number, 'exit': 'refused', 'cancel_phase': 'none',
                      'result': None, 'cleanup': False}
            start = self.clock()
            phase = 'boot'
            hard = min(start + 90, self.until)
            # Reserve 1s uncertain-create recovery + full 6.5s stop/proof/remove.
            # Extra .5s margin is not available for extending any deadline.
            deadline = hard - 8
            self.generation += 1
            generation = self.generation
            self.valid = True
            self.failure = None
            try:
                self.call('capacity', until=deadline)
                cid = self.call('create', number, until=deadline)
                record['container_id'] = cid
                self.call('verify_config', cid, until=deadline)
                require(self.alive() and self.clock() < deadline)
                self.call('start', cid, until=deadline)
                # Capture process cgroup before release; unknown group prevents retry.
                self.call('group', cid, until=deadline)
                released = False
                while True:
                    if not self.alive():
                        self.valid = False
                        record.update(exit='cancelled', cancel_phase=phase)
                        break
                    if self.clock() >= deadline:
                        self.valid = False
                        record.update(exit='timeout', cancel_phase=phase)
                        break
                    self.call('capacity', until=deadline)
                    record.update(self.call('usage', cid, until=deadline))
                    phase, result = self.call('status', cid, until=deadline)
                    if number == 2 and phase in ('load', 'decode'):
                        self.valid = False
                        record.update(exit='cancelled', cancel_phase=phase)
                        break
                    if phase == 'failed':
                        record['exit'] = 'worker_failed'
                        break
                    if phase == 'done':
                        require(self.alive() and self.clock() < deadline)
                        require(self.valid and generation == self.generation)
                        record['result'] = numeric_result(result)
                        record['exit'] = 'completed' if number == 1 else 'cancel_window_missed'
                        break
                    if phase == 'ready' and not released:
                        self.call('verify_config', cid, until=deadline)
                        self.call('group', cid, until=deadline)
                        require(self.alive() and self.clock() < deadline)
                        self.call('release', cid, until=deadline)
                        released = True
                    self.sleep(min(.05, max(0, deadline - self.clock())))
            except Exception as error:
                record['exit'] = 'refused'
                record['result'] = None
                failure = self.failure if self.failure and self.failure['stage'] == self.stage else None
                record['diagnostic'] = failure or {'stage': self.stage, 'error': type(error).__name__}
                self.blocked = True
            finally:
                self.valid = False
                record['owned_name'] = getattr(self.a, 'name', None)
                if cid is None:
                    try:
                        cid = self.call('recover_created', until=min(self.clock() + 1, hard - 6.5))
                        if cid:
                            record['container_id'] = cid
                    except Exception:
                        self.blocked = True
                if cid:
                    record['cleanup'], record['termination_s'] = self.cleanup(cid, hard)
                if not record['cleanup']:
                    self.blocked = True
                    record['result'] = None
                if record['exit'] != 'completed':
                    record['result'] = None
                record['elapsed_s'] = self.clock() - start
                records.append(record)
            # A second attempt is a cancellation probe, not a recovery retry.
            if record['exit'] != 'completed':
                break
        return {'attempts': records, 'blocked': self.blocked,
                'fixture_sha256': FIXTURE_HASH, 'image': IMAGE, 'snapshot': REVISION}


def cleanup_payload(adapter, disposable):
    """Detached final decision: an empty ID set alone never proves absence."""
    if adapter.ids or adapter.create_state not in ('never_created', 'absent'):
        return False
    disposable.chmod(0o755)
    for name in ('policy.py', 'worker.py'):
        (disposable / name).unlink()
    disposable.rmdir()
    return not disposable.exists()


def detached(code):
    """Fork before any Docker mutation; child is the independent local supervisor.

    Parent death/SSH HUP closes the pipe. Child survives the SSH process group,
    receives EOF and cleans up. Absolute attempt/session deadlines also apply.
    No persistent service/task/account is installed.
    """
    require(sys.platform == 'linux' and os.geteuid() == 0)
    read_control, write_control = os.pipe()
    read_ready, write_ready = os.pipe()
    token = uuid.uuid4().hex
    report_dir = Path(tempfile.mkdtemp(prefix='c2-7-'))
    pid = os.fork()
    if pid == 0:
        os.close(write_control)
        os.close(read_ready)
        os.setsid()
        cancelled = [False]
        signal.signal(signal.SIGHUP, signal.SIG_IGN)
        for sig in (signal.SIGTERM, signal.SIGINT):
            signal.signal(sig, lambda *_: cancelled.__setitem__(0, True))
        with open(os.devnull, 'r+b') as sink:
            for fd in (0, 1, 2):
                os.dup2(sink.fileno(), fd)
        os.set_blocking(read_control, False)

        def alive():
            if cancelled[0]:
                return False
            if select.select([read_control], [], [], 0)[0]:
                return os.read(read_control, 1) != b''
            return True

        try:
            lock_fd = acquire_session_lock()
            os.write(write_ready, b'R')
            os.close(write_ready)
            require(bool(select.select([read_control], [], [], 2)[0]))
            require(os.read(read_control, 1) == b'G')
            disposable = report_dir / 'payload'
            disposable.mkdir(mode=0o755)
            for name in ('policy.py', 'worker.py'):
                target = disposable / name
                target.write_bytes((code / name).read_bytes())
                target.chmod(0o444)
            disposable.chmod(0o555)
            adapter = Docker(token, disposable)
            result = Session(adapter, alive).run()
            result['image_id'] = adapter.image_id
            result['create_state'] = adapter.create_state
            result['payload_cleanup'] = cleanup_payload(adapter, disposable)
        except BaseException:
            result = {'exit': 'supervisor_refused', 'blocked': True}
        (report_dir / 'metrics.json').write_text(json.dumps(result))
        os._exit(0)
    os.close(read_control)
    os.close(write_ready)

    def cancel(*_):
        raise KeyboardInterrupt

    old_handlers = {sig: signal.signal(sig, cancel) for sig in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM)}
    try:
        require(bool(select.select([read_ready], [], [], 2)[0]))
        require(os.read(read_ready, 1) == b'R')
        os.write(write_control, b'G')  # Supervisor established before any launch.
        while os.waitpid(pid, os.WNOHANG)[0] == 0:
            time.sleep(.1)
    except KeyboardInterrupt:
        pass
    finally:
        os.close(write_control)  # EOF requests immediate cancellation/SSH-loss cleanup.
        os.close(read_ready)
        for sig, old in old_handlers.items():
            signal.signal(sig, old)
    # Report intentionally retained after SSH loss for exact-ID recovery/review.
    print(json.dumps({'metrics_file': str(report_dir / 'metrics.json')}))
    report = report_dir / 'metrics.json'
    if not report.exists():
        return 3  # Cancellation/cleanup pending; never report success early.
    result = json.loads(report.read_text())
    attempts = result.get('attempts', [])
    return 0 if (not result.get('blocked', True) and len(attempts) == 2 and
                 [x['exit'] for x in attempts] == ['completed', 'cancelled'] and
                 all(x['cleanup'] for x in attempts)) else 2


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--execute', action='store_true')
    parser.add_argument('--approval', default='')
    parser.add_argument('--quiet-window-confirmed', action='store_true')
    args = parser.parse_args(argv)
    if not args.execute:
        print(json.dumps(plan(), sort_keys=True))
        return 0
    if args.approval != APPROVAL or not args.quiet_window_confirmed:
        print('{"exit":"approval_required"}')
        return 2
    try:
        code = Path(__file__).resolve().parent
        require(',' not in str(code) and '\n' not in str(code))
        return detached(code)
    except Exception:
        print('{"exit":"preflight_refused"}')
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
