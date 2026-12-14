# SPDX-License-Identifier: AGPL-3.0-or-later
"""Test-only spawn barrier: boot/import time is outside executor contract checks."""
import multiprocessing
import time


def synth(text): return '<b>Generated</b> ' + text[:40]
def fails(text): raise ValueError('private diagnostic must not survive')
def slow(text): time.sleep(3); return 'late'


def ready_generate(send, fn, text, ready, go):
    import enrichment
    ready.set()
    if not go.wait(120):
        send.close()
        return
    enrichment._generate(send, fn, text)


class ReadyContext:
    """Start real child at Process construction; start() releases its callable.

    LocalExecutor starts its wall clock AFTER Process construction. This deliberately
    moves Windows boot/import overhead out of the contract under test, without
    altering production deadlines. Readiness is bounded separately, never a sleep.
    """
    def __init__(self):
        self.ctx = multiprocessing.get_context('spawn')

    def Pipe(self, **kw):
        return self.ctx.Pipe(**kw)

    def Process(self, *, target, args, daemon):
        import enrichment
        assert target is enrichment._generate, 'unexpected production worker target'
        ready, go = self.ctx.Event(), self.ctx.Event()
        p = self.ctx.Process(target=ready_generate, args=(*args, ready, go), daemon=daemon)
        p.start()
        if not ready.wait(120):
            p.terminate(); p.join(5)
            if p.is_alive(): p.kill(); p.join(5)
            if not p.is_alive(): p.close()
            raise AssertionError('synthetic worker did not become ready in 120 seconds')

        class Started:
            def start(self): go.set()
            def __getattr__(self, name): return getattr(p, name)
        return Started()
