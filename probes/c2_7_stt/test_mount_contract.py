# SPDX-License-Identifier: AGPL-3.0-or-later
"""Regression for native CLI rejection before any container creation."""
import unittest
import policy


class MountContractTests(unittest.TestCase):
    def test_both_recursive_readonly_binds_explicitly_request_private_propagation(self):
        args = policy.create_args('probe', 'token', '/disposable/code')
        mounts = [args[i + 1] for i, value in enumerate(args) if value == '--mount']
        self.assertEqual(len(mounts), 2)
        expected = [('/model', str(policy.MODEL_ROOT)), ('/probe', '/disposable/code')]
        for mount, (target, source) in zip(mounts, expected):
            with self.subTest(target=target):
                fields = mount.split(',')
                self.assertEqual(len(fields), 6)
                self.assertEqual(set(fields), {
                    'type=bind', 'src=' + source, 'dst=' + target, 'readonly',
                    'bind-recursive=readonly', 'bind-propagation=rprivate',
                })


if __name__ == '__main__':
    unittest.main()
