# SPDX-License-Identifier: AGPL-3.0-or-later
"""Regression for native CLI rejection before any container creation."""
import unittest
import policy


class MountContractTests(unittest.TestCase):
    def test_model_bind_uses_rslave_and_code_bind_rprivate_both_recursive_readonly(self):
        args = policy.create_args('probe', 'token', '/disposable/code')
        mounts = [args[i + 1] for i, value in enumerate(args) if value == '--mount']
        self.assertEqual(len(mounts), 2)
        expected = [('/model', str(policy.MODEL_ROOT), 'rslave'),
                    ('/probe', '/disposable/code', 'rprivate')]
        for mount, (target, source, propagation) in zip(mounts, expected):
            with self.subTest(target=target):
                fields = mount.split(',')
                self.assertEqual(len(fields), 6)
                self.assertEqual(set(fields), {
                    'type=bind', 'src=' + source, 'dst=' + target, 'readonly',
                    'bind-recursive=readonly', 'bind-propagation=' + propagation,
                })

    def test_swapped_propagation_modes_are_not_emitted(self):
        args = policy.create_args('probe', 'token', '/disposable/code')
        mounts = [args[i + 1] for i, value in enumerate(args) if value == '--mount']
        self.assertIn('bind-propagation=rslave', mounts[0])
        self.assertNotIn('rprivate', mounts[0])
        self.assertIn('bind-propagation=rprivate', mounts[1])
        self.assertNotIn('rslave', mounts[1])


if __name__ == '__main__':
    unittest.main()
