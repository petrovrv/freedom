"""Synthetic regression for ignored Web result metadata and privacy rules."""
from test_keeper import Base, ev


class ResultExclusions(Base):
    def test_result_cannot_bypass_site_object_or_forget(self):
        values = ({}, {'source_event': '0' * 32, 'output_event': '1' * 32},
                  {'source_event': []}, None, [], 'invalid', 7)
        n = 1
        for rule in ('site', 'object', 'forget'):
            for value in values:
                with self.subTest(rule=rule, result=value):
                    url = 'https://case%d.example.org/page' % n
                    original = self.one(ev(n, url=url))
                    n += 1
                    if rule == 'site':
                        self.k.exclusion_set({'kind': 'site', 'value': url})
                    elif rule == 'object':
                        self.k.exclusion_set({'kind': 'object', 'addr': original['addr']})
                    else:
                        self.k.store.forget(original['addr'])
                    before = {t: self.count(t) for t in ('objects', 'events', 'links', 'versions')}
                    result = self.one(ev(n, url=url, result=value))
                    n += 1
                    self.assertEqual(result.get('code'), 'excluded', result)
                    self.assertEqual(before, {t: self.count(t) for t in before})

    def test_ignored_result_does_not_change_unexcluded_web_observation(self):
        for n, value in enumerate(({}, {'source_event': []}, None, [], 'invalid', 7), 1):
            with self.subTest(result=value):
                self.assertTrue(self.one(ev(n, result=value))['ok'])
