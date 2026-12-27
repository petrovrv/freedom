# SPDX-License-Identifier: AGPL-3.0-or-later
"""Regression for native CLI rejection before any container creation."""
import unittest
import policy


class MountContractTests(unittest.TestCase):
    def mounts(self):
        args = policy.create_args('probe', 'token', '/disposable/code')
        return [args[i + 1] for i, value in enumerate(args) if value == '--mount']

    def test_model_is_readonly_volume_subpath_without_bind_or_propagation(self):
        model, _ = self.mounts()
        self.assertEqual(set(model.split(',')), {
            'type=volume', 'src=whisper_hf-cache', 'dst=/model',
            'volume-subpath=models--Systran--faster-whisper-small', 'readonly'})
        self.assertEqual(len(model.split(',')), 5)
        for word in ('bind', 'propagation', 'rslave', 'rshared', 'volume-nocopy'):
            self.assertNotIn(word, model)

    def test_probe_code_bind_stays_private_recursive_readonly(self):
        _, code = self.mounts()
        self.assertEqual(set(code.split(',')), {
            'type=bind', 'src=/disposable/code', 'dst=/probe', 'readonly',
            'bind-recursive=readonly', 'bind-propagation=rprivate'})
        self.assertEqual(len(code.split(',')), 6)

    def test_only_two_mounts_and_no_volume_flags(self):
        args = policy.create_args('probe', 'token', '/disposable/code')
        self.assertEqual(len(self.mounts()), 2)
        self.assertFalse([a for a in args if a in ('-v', '--volume') or a.startswith('--volume')])


if __name__ == '__main__':
    unittest.main()
