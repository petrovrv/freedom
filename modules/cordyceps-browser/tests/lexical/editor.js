import {createEditor, $getRoot, $createParagraphNode, $createTextNode} from 'lexical';
import {registerPlainText} from '@lexical/plain-text';
import {registerHistory, createEmptyHistoryState} from '@lexical/history';
const editor=createEditor({namespace:'replace-regression',onError:e=>{throw e;}});
editor.setRootElement(document.getElementById('managed'));
registerPlainText(editor);
registerHistory(editor,createEmptyHistoryState(),300);
editor.update(()=>{$getRoot().append($createParagraphNode().append($createTextNode('old draft')));},{discrete:true});
window.ready=true;
