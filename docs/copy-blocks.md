# Copyable text in chat

Use a fenced Markdown block with the language `copy` for text a person will paste elsewhere.
Keep the recipient label, language, explanations and alternatives outside the block. Each
variant has its own block. The contents are literal plain text; do not add Markdown formatting
or quote marks. For text containing backticks, use a longer fence.

````markdown
Text to send:

```copy
Hello,

Thank you for your message.
```
````

The renderer shows a bordered, read-only text field and a Copy button. The button copies only
its text, retaining paragraphs, punctuation and URLs. Keyboard/touch selection stays inside
the field; native mobile selection menus depend on the browser. Clipboard failures use a
selected-field fallback and show an explicit error if copying fails. No sending is performed.
Ordinary code fences keep their existing appearance. New and resumed jobs submitted from
CO Web receive the formatting instruction. Existing answers are not rewritten.
