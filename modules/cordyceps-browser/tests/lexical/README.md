# Managed editor replacement fixture

This uses Lexical 0.22.0 with plain-text and history plugins on synthetic text, without a personal browser profile or network services. The ordinary smoke suite also includes a small selectionchange-driven editor model.

On a local disk, run `npm install --ignore-scripts` and `npm run build` in this directory. Set `AIWB_POLISH_LEXICAL_FIXTURE` to the absolute path of `bundle.js` before running Preview --smoke. The suite then tests whole-draft replacement and native Ctrl+Z against real Lexical, in addition to partial replacement in a textarea.

The original synchronous focus/select/insertText implementation leaves the draft unchanged in this fixture; the replacement waits for selection reconciliation. This does not claim coverage of the live WhatsApp build.
