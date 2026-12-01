import json,unittest
from types import SimpleNamespace
from unittest.mock import patch
import webctl
class Tests(unittest.TestCase):
 def test_plan_never_connects(self):
  with patch.object(webctl.relayctl,'ssh') as ssh:
   r=webctl.registration()
  ssh.assert_not_called();self.assertEqual(r['exec'][0],'/usr/bin/python3');self.assertEqual(set(r['agentActions']),set(webctl.AGENT))
 def test_foreign_binding_never_writes(self):
  a=SimpleNamespace(slug='test',env='other')
  with patch.object(webctl.relayctl,'ssh',return_value=json.dumps({'env':'test'})) as ssh:
   with self.assertRaises(SystemExit):webctl.add(a)
  self.assertEqual(ssh.call_count,1)
 def test_own_binding_is_private_atomic(self):
  a=SimpleNamespace(slug='test',env='test')
  with patch.object(webctl.relayctl,'ssh',side_effect=[json.dumps({'env':'test'}),'','']) as ssh:webctl.add(a)
  command=ssh.call_args_list[1].args[1]
  self.assertIn('0700 -o aiwb-test',command);self.assertIn('chmod 0640 /etc/web/test.env.new',command);self.assertIn('mv /etc/web/test.env.new /etc/web/test.env',command)
if __name__=='__main__':unittest.main()
