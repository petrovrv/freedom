# SPDX-License-Identifier: AGPL-3.0-or-later
"""Exact source permission at the worker boundary, without external services."""
import hashlib
from unittest.mock import Mock
import relayd

CHAT='aiwb://test/co/chat/CHAT-20261205000000-TEST'

class Keys:
    def __init__(self,request):self.request=request
    def open(self,*a):return 'public',self.request
    def seal(self,*a):return a[-1]

def test_worker_rechecks_and_replaces_forged_proof():
    handler=Mock(page_actions=['obj_link'],outward_actions={})
    handler.call.return_value={'ct':'', 'ok':True}
    def ask(check):
        request={'ts':1000,'action':'obj_link','args':{'source':CHAT},
                 '_source_verified':{'env':'test','addr':CHAT}}
        return relayd.answer(Keys(request),{'calendar':handler},'test',{'module':'calendar','id':'id'},
                             now=1,core_check=check)
    # A prior allowed call is not a cache/grant for the next one.
    assert ask(lambda addr:addr==CHAT)['ok']
    assert handler.call.call_args[0][0]['_source_verified']=={'env':'test','addr':CHAT}
    handler.call.reset_mock()
    assert ask(lambda addr:False)=={'ok':False,'error':'not_found'}
    handler.call.assert_not_called()
    assert ask(None)=={'ok':False,'error':'not_found'}

def test_mail_check_exact_account_existing_thread_and_live_binding():
    mail=Mock();account='synthetic@example.org'
    prefix=hashlib.sha256(account.encode()).hexdigest()[:12]
    addr=f'aiwb://test/concierge-mail/thread/{prefix}.thread1'
    mail.status.return_value={'account':account,'bound':True}
    mail.call.return_value={'ok':True,'result':{'thread':'thread1','messages':[{'id':'1'}]}}
    handlers={'concierge-mail':mail}
    assert relayd.calendar_source_visible(handlers,'test',addr,None)
    assert not relayd.calendar_source_visible(handlers,'test',addr.replace(prefix,'0'*12),None)
    assert not relayd.calendar_source_visible(handlers,'other',addr,None)
    mail.call.return_value={'ok':True,'result':{'thread':'thread1','messages':[]}}
    assert not relayd.calendar_source_visible(handlers,'test',addr,None)
    mail.status.return_value={'account':account,'bound':False}
    assert not relayd.calendar_source_visible(handlers,'test',addr,None)

def test_handler_passes_internal_proof_over_pipe():
    h=relayd.Handler('calendar',[],{})
    h.ask=Mock(return_value={'ok':True,'result':{}})
    proof={'env':'test','addr':CHAT}
    h.call({'action':'obj_link','args':{},'_source_verified':proof})
    assert h.ask.call_args[0][0]['_source_verified']==proof


def test_imported_object_sources_use_current_keeper_acl():
    concept='aiwb://test/co/concept/1'
    assert relayd.calendar_source_visible({},'test',concept,lambda addr:addr==concept)
    assert not relayd.calendar_source_visible({},'test',concept,lambda addr:False)
    addr='aiwb://test/files/file/00000000000000000000000001'
    keeper=Mock()
    keeper.status.return_value={'bound':True}
    keeper.call.return_value={'ok':True,'result':{'addr':addr,'state':'live','level':4}}
    assert relayd.calendar_source_visible({'files':keeper},'test',addr,None)
    keeper.call.return_value={'ok':False,'error':'not_found'}
    assert not relayd.calendar_source_visible({'files':keeper},'test',addr,None)
    keeper.status.return_value={'bound':False}
    keeper.call.reset_mock()
    assert not relayd.calendar_source_visible({'files':keeper},'test',addr,None)
    keeper.call.assert_not_called()


def test_foreign_source_is_external_without_local_resolution(monkeypatch):
    monkeypatch.setenv('AIWB_SITE_URL', 'https://home.example')
    check = Mock(side_effect=AssertionError('no local lookup for foreign authority'))
    assert relayd.calendar_source_visible({}, 'test', 'aiwb://peer@OTHER.example/co/chat/X', check)
    check.assert_not_called()
    local = Mock(return_value=True)
    assert relayd.calendar_source_visible({}, 'test', CHAT.replace('test/', 'test@HOME.example/'), local)
    local.assert_called_once_with(CHAT)
