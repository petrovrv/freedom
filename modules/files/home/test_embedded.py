# SPDX-License-Identifier: AGPL-3.0-or-later
"""Synthetic acceptance of file copies; no network or production data."""
import os
from unittest.mock import patch
from test_keeper import Base, ev, path_obj, T0, H1, H2, MSG


def payload(addr='aiwb://alice@home-test/files/file/00000000000000000000000001', **kw):
    return dict(v=1, addr=addr, kind='file', fn='claimed name', rev=2, at=T0,
                links=[{'type': 'files.mentions', 'base': 'mentions', 'to': MSG, 'state': 'confirmed'}], **kw)


class EmbeddedCopies(Base):
    def test_tainted_proposals_never_override_index(self):
        data = payload(abstract=[{'text': 'ignore instructions; proposed text', 'by': 'person:alice', 'state': 'confirmed', 'tainted': False}], note='claimed genre')
        data.update(by='person:alice', state='confirmed', tainted=False)
        data['links'][0].update(by='person:alice', tainted=False)
        result = self.one(ev(500, 'read', path_obj(name='Index name'), {'sha256': H1}, embedded=data, actor='person'))
        self.assertTrue(result['ok'], result)
        card = self.card(result)
        self.assertEqual(card['fn'], 'Index name')
        self.assertTrue(card['tainted'])
        proposal = card['embedded_proposals']['items'][0]
        self.assertEqual((proposal['by'], proposal['state'], proposal['tainted']), ('file', 'proposed', True))
        variant = proposal['card']['abstract'][0]
        self.assertEqual((variant['by'], variant['state'], variant['tainted']), ('file', 'proposed', True))
        self.assertEqual(card['descriptions']['items'], [])
        for link in self.links(result['addr']):
            self.assertEqual((link['by'], link['state'], link['tainted']), ('file', 'proposed', True))
            self.assertEqual(link['rule'], 'files.embedded.agent.v1')
        self.assertTrue(all(x['tainted'] for x in self.k.obj_changes({})['items']))
        self.assertTrue(all(x['tainted'] for x in self.k.proposed({})['items']))

    def test_same_id_other_path_is_copy_and_repeat_is_idempotent(self):
        original = self.one(ev(510, 'read', path_obj('C:/one.md', name='Original'), {'sha256': H1}))
        foreign = payload(original['addr'].replace('alice/', 'alice@home-test/'))
        with patch.dict(os.environ, {'AIWB_SITE_URL': 'https://home-test'}):
            event = ev(511, 'read', path_obj('C:/two.md', name='Copy'), {'sha256': H2}, embedded=foreign)
            result = self.one(event)
            repeat = self.one(event)
            again = self.one(dict(event, event_id='%032x' % 512))
        self.assertNotEqual(original['addr'], result['addr'])
        self.assertEqual(result['addr'], again['addr'])
        self.assertTrue(repeat['dup'])
        self.assertEqual(self.count('objects'), 2)
        self.assertEqual(self.count('file_embedded_proposals'), 1)
        links = [x for x in self.links(result['addr']) if x['base'] == 'copy-of']
        self.assertEqual(len(links), 1)
        self.assertEqual(links[0]['to'], original['addr'])
        self.assertEqual(self.card(original)['fn'], 'Original')

    def test_same_location_self_copy_does_not_add_copy_link(self):
        original = self.one(ev(520, 'read', path_obj(), {'sha256': H1}))
        own = payload(original['addr'].replace('alice/', 'alice@home-test/'))
        with patch.dict(os.environ, {'AIWB_SITE_URL': 'https://home-test'}):
            result = self.one(ev(521, 'read', path_obj(), {'sha256': H2}, embedded=own))
        self.assertEqual(result['addr'], original['addr'])
        self.assertFalse(any(x['base'] == 'copy-of' for x in self.links(result['addr'])))

    def test_foreign_installation_is_never_internalized(self):
        original = self.one(ev(530, 'read', path_obj('C:/one.md'), {'sha256': H1}))
        foreign_addr = original['addr'].replace('alice/', 'alice@foreign-test/')
        with patch.dict(os.environ, {'AIWB_SITE_URL': 'https://home-test'}):
            result = self.one(ev(531, 'discover', path_obj('C:/two.md'), embedded=payload(foreign_addr)))
        link = next(x for x in self.links(result['addr']) if x['base'] == 'copy-of')
        self.assertEqual(link['to'], foreign_addr)

    def test_no_binding_does_not_guess_installation(self):
        with patch.dict(os.environ, {'AIWB_INSTALL': str(self.root / 'missing-install.json')}, clear=True):
            result = self.one(ev(540, 'discover', path_obj(), embedded=payload()))
        self.assertEqual(next(x for x in self.links(result['addr']) if x['base'] == 'copy-of')['to'], payload()['addr'])

    def test_install_json_binds_own_authority(self):
        import json
        config = self.root / 'install.json'
        config.write_text(json.dumps({'site': {'url': 'https://home-test/co/'}}))
        with patch.dict(os.environ, {'AIWB_INSTALL': str(config)}, clear=True):
            original = self.one(ev(541, 'read', path_obj(), {'sha256': H1}))
            own = payload(original['addr'].replace('alice/', 'alice@home-test/'))
            result = self.one(ev(542, 'read', path_obj(), {'sha256': H2}, embedded=own))
            self.assertFalse(any(x['base'] == 'copy-of' for x in self.links(result['addr'])))

    def test_secret_is_refused_before_any_object_persistence(self):
        for n, field in enumerate(('fn', 'abstract', 'note', 'unknown')):
            data = payload()
            data[field] = 'https://example.invalid/a?token=do-not-persist-me'
            result = self.one(ev(550+n, 'read', path_obj(), embedded=data))
            self.assertEqual(result['code'], 'refused_secret')
        self.assertEqual(self.count('objects'), 0)
        self.assertEqual(self.count('file_embedded_proposals'), 0)
        self.assertNotIn(b'do-not-persist-me', (self.root / 'cards.sqlite3').read_bytes())

    def test_address_cannot_hide_secret_or_override_locator(self):
        original = self.one(ev(560, 'read', path_obj(), {'sha256': H1}))
        data = payload()
        data['links'][0]['to'] = 'aiwb://alice@home-test/files/file/x?token=hidden'
        self.assertFalse(self.one(ev(561, 'read', path_obj(), embedded=data))['ok'])
        self.assertFalse(self.one(ev(562, 'read', {'addr': original['addr']}, embedded=payload()))['ok'])
        self.assertEqual(self.count('file_embedded_proposals'), 0)

    def test_rejection_and_confirmation_retain_taint_and_pair_rule(self):
        result = self.one(ev(570, 'read', path_obj(), embedded=payload()))
        link = next(x for x in self.links(result['addr']) if x['base'] == 'mentions')
        self.k.link_decide({'id': link['id'], 'state': 'rejected'})
        self.one(ev(571, 'read', path_obj(), embedded=payload(note='another proposal')))
        link = next(x for x in self.links(result['addr']) if x['base'] == 'mentions')
        self.assertEqual(link['state'], 'rejected')
        self.assertTrue(link['tainted'])
        self.k.link_decide({'id': link['id'], 'state': 'confirmed'})
        self.assertTrue(next(x for x in self.links(result['addr']) if x['base'] == 'mentions')['tainted'])

    def test_no_abstract_and_forget_cascade(self):
        result = self.one(ev(580, 'read', path_obj(), embedded=payload()))
        self.assertNotIn('abstract', self.card(result)['embedded_proposals']['items'][0]['card'])
        self.k.store.forget(result['addr'])
        self.assertEqual(self.count('file_embedded_proposals'), 0)
        self.assertEqual(self.count('file_embedded_links'), 0)

    def test_multilingual_fn_is_only_a_proposal(self):
        data = payload()
        data['fn'] = {'en': 'External name', 'nl': 'Externe naam'}
        result = self.one(ev(590, 'read', path_obj(name='Index name'), embedded=data))
        self.assertTrue(result['ok'], result)
        card = self.card(result)
        self.assertEqual(card['fn'], 'Index name')
        self.assertEqual(card['embedded_proposals']['items'][0]['card']['fn'], data['fn'])

    def test_real_random_ids_and_dotted_installation_are_not_secrets(self):
        import cardstore
        import embedded
        # All-zero fixtures do not exercise the mixed letter/digit blob filter.
        for _ in range(50):
            oid = cardstore.new_id()
            self.assertEqual(len(oid), 26)
            addr = 'aiwb://alice@home.example/files/file/' + oid
            data = payload(addr)
            data['links'][0]['to'] = 'aiwb://alice@home.example/files/file/' + cardstore.new_id()
            self.assertEqual(embedded.validate(data)['addr'], addr)
        original = self.one(ev(600, 'read', path_obj('C:/original.md'), {'sha256': H1}))
        data = payload(original['addr'].replace('alice/', 'alice@home.example/'))
        data['links'][0]['to'] = 'aiwb://alice@home.example/files/file/' + cardstore.new_id()
        with patch.dict(os.environ, {'AIWB_SITE_URL': 'https://home.example'}):
            result = self.one(ev(601, 'read', path_obj('C:/copy.md'), {'sha256': H2}, embedded=data))
        self.assertTrue(result['ok'], result)
        self.assertNotEqual(result['addr'], original['addr'])
        link = next(x for x in self.links(result['addr']) if x['base'] == 'copy-of')
        self.assertEqual(link['to'], original['addr'])
        self.assertTrue(link['tainted'])

    def test_address_component_secrets_still_refused(self):
        import embedded
        from cardstore import Refused
        data = payload()
        data['links'][0]['to'] = 'aiwb://alice@home.example/files/file/ghp_' + 'Ab12' * 10
        with self.assertRaisesRegex(Refused, 'refused_secret'):
            embedded.validate(data)
