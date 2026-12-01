import copy,json,pathlib,sys,unittest
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]))
import freedom_modules as fm
ROOT=pathlib.Path(__file__).resolve().parents[2]/'modules'/'cordyceps-browser'
class Tests(unittest.TestCase):
 def setUp(self):self.m=json.loads((ROOT/'module.json').read_text(encoding='utf-8'))
 def test_valid(self):self.assertEqual(fm.check_ext1(self.m,ROOT),[])
 def test_undeclared_op(self):
  self.m['provides']['objects']['calls']['call']='foreign_op'
  self.assertTrue(any('objects.calls' in x for x in fm.check_ext1(self.m,ROOT)))
 def test_extra_field(self):
  self.m['provides']['objects']['calls']['url']='https://example.test'
  self.assertTrue(any('objects.calls' in x for x in fm.check_ext1(self.m,ROOT)))
if __name__=='__main__':unittest.main()
