---
name: toolbox
description: Manage this tool library — search for an existing tool, create a new one from the template, validate, security-scan tools (secrets, hosts, remote exec, TLS off, writes), regenerate INDEX.md, commit, archive an unused tool; tools of Freedom modules (install a tool from a module or export folder, module on/off/remove — tools of a switched-off module are refused by the MCP server); MCP tools app_list / app_action / app_action_status - actions of Freedom apps for the agent with the rights of the job's environment (outward ones wait for the person's Run on a card); MCP tools obj_get / obj_about / obj_search - cards of aiwb:// objects, their links and "everything about X" (links by weight + the home keepers to ask) as the job's environment sees them.
version: 1.18.0
entry: toolbox.py
requires: [git]
secrets: []
---

# toolbox

Обслуживает библиотеку `G:\My Drive\AI-Workbench\tools`. Правила библиотеки — `../README.md`.

## Вызов

Из папки `tools`:

```
python toolbox/toolbox.py list                      # одна строка на инструмент
python toolbox/toolbox.py search pdf merge          # SKILL.md содержит все слова
python toolbox/toolbox.py new outlook-export        # новый инструмент из _template
python toolbox/toolbox.py check                     # проверить frontmatter, entry и безопасность всех инструментов
python toolbox/toolbox.py scan [name ...] [--json] [-v]  # только проверка безопасности (без имён — вся библиотека)
python toolbox/toolbox.py index                     # пересобрать INDEX.md
python toolbox/toolbox.py commit outlook-export -m "Add outlook-export"
python toolbox/toolbox.py archive outlook-export -m "no agent job used it for 60 days"
python toolbox/toolbox.py install gmail-draft --from <folder with gmail-draft/> [--update]   # 1.7.0
python toolbox/toolbox.py module mail-sheets --state enabled|disabled|removed [--tools a,b] [--version V]
python toolbox/toolbox.py modules [--json]
```

`index` и `commit` переписывают `INDEX.md` и блок между `<!-- aiwb-tools-index:begin -->` и `<!-- aiwb-tools-index:end -->` в `%USERPROFILE%\.claude\CLAUDE.md` и (с 1.2.0) в `%USERPROFILE%\.codex\AGENTS.md` (или `%CODEX_HOME%\AGENTS.md`), чтобы каждая сессия Claude и Codex на этом компьютере видела список инструментов. Codex в режиме Chat запускается с `project_doc_max_bytes=0` и `AGENTS.md` не читает; список видит Codex в режиме Cowork.

`commit` коммитит только перечисленные папки и `INDEX.md`; занятый `index.lock` ждёт до 60 с. С 1.5.0 перед коммитом проверяет безопасность этих инструментов: при ошибке (`error`) без исключения коммит не делается, код выхода 1.

`archive` (с 1.6.0) переносит инструмент в `_archive/<имя>` (`git mv`), дописывает в «Историю» его SKILL.md строку `- archived — дата — причина`, пересобирает `INDEX.md` и коммитит перенос; дальше как у `commit` — push, зеркало, сайт. Папки на `_` не видны в `list`, `INDEX.md`, MCP `aiwb-tools` и на сайте. Вернуть: `git mv _archive/<имя> <имя>`, затем `commit <имя>`. Архив предлагает ночной проход по заданиям (CO Web → Waiting for you → Tool library, `cron/tool-learn.php`): принятое предложение выполняет агент-задание, которое перед `archive` проверяет задачи планировщика и `schedules.json`.

## Инструменты модулей Freedom (с 1.7.0)

Модуль Freedom (SPEC §3.6, `install/freedom_modules.py` в исходниках) перечисляет свои инструменты библиотеки в `module.json` → `provides.tools`. Установщик вызывает toolbox сам:

- `install NAME --from DIR` — копирует `DIR/NAME` в библиотеку (папка `tools/` модуля или выгрузки Freedom). Инструмент той же или более новой версии уже есть — ничего не делает (`present`); более старая — заменяет только с `--update`. Копия проходит проверку безопасности; при ошибке не ставится. Коммит не делается (`commit NAME`, если библиотека — git).
- `module ID --state enabled|disabled|removed [--tools a,b]` — записывает, какие инструменты принадлежат модулю и включён ли он. Файл состояния — `tool-modules.json` рядом с `install.json` (`%LOCALAPPDATA%\AIWorkbench\`; `AIWB_TOOL_MODULES`), вне библиотеки: библиотека — git с зеркалом и копией на сайте, а выключатель — факт одной установки. `removed` снимает запись, файлы инструментов остаются.
- Инструмент, которым владеют только выключенные модули, `mcp_server.py` показывает в `tool_list` как «unavailable here: … (module X is off …)», а `tool_run` отказывает с этой причиной. В блок `CLAUDE.md`/`AGENTS.md` он не попадает; `INDEX.md` (в git) по-прежнему перечисляет всю библиотеку. Инструменты, которых нет ни в одном модуле (ядро, свои инструменты владельца), не затрагиваются; без файла состояния всё работает как до 1.7.0.
- Копия библиотеки на сайте (`site-sync`) файла состояния не получает: выключенный модуль на сайте пока не отключает инструмент.
- Тест: `python toolbox/tests/test_modules.py` (временная библиотека; `AIWB_CLAUDE_MD`, `AIWB_AGENTS_MD`, `AIWB_TOOL_MODULES` уводят записи от настоящих файлов).

## Действия приложений для агента (с 1.8.0)

`mcp_server.py` (`aiwb-tools`) кроме `tool_list/tool_help/tool_run` даёт агенту `app_list`, `app_action` и (с 1.9.0) `app_action_status` (`apps.py`, Freedom F14b-1, SPEC §3.6a п. 5). Приложение (модуль Freedom) описывает в `module.json` → `provides.actions` часть своих операций `server.ops.user`: `{op, description, args, outward}`.

- `app_list` — приложения окружения задания с действиями: описание, схема аргументов, флаг `outward`.
- `app_action {app, action, args}` — выполняет действие так, как его выполнил бы человек этого окружения из приложения (те же права, ответ модуля как есть). После действия открытые страницы приложения в CO Web получают событие ext/1 `refresh`.
- Кто: сервер (`db.php` host ops `app_list`/`app_action`, `co-agent/web/agent/apps-lib.php`) берёт окружение, чат и права из строки задания `AIWB_JOB_ID`; задание должно ещё идти. Ключ хоста — `AIWB_DB_KEY_FILE` на сайте, keyring `aiwb/co-push` дома; адрес — `AIWB_DB_URL` или `site.url` из install.json. Задание члена семьи (`AIWB_JOB_ROLE=member`, с 1.18.0) ключа хоста не читает: `apps.py` шлёт `{jobId, nonce, op, params}` в локальный канал Bridge (`AIWB_APP_PIPE`, одноразовое `AIWB_JOB_NONCE` этого запуска, Bridge 1.25.0+), Bridge сверяет пару с идущим заданием, разрешает только операции приложений и сам вызывает `db.php` своим ключом.
- `outward: true` (действует вне Workbench: письма, чужие календари, устройства дома) — с 1.9.0 (F14b-2) не выполняется сразу: сервер заводит карточку в «Waiting for you» человека этого окружения (что, приложение, аргументы словами, из какого чата), агент получает `{status: pending, requestId, expiresUtc}`. Человек жмёт «Run» или «Decline»; карточка живёт 30 мин, решение одноразовое (повтор отвергается), выполняется с правами человека. Итог — `app_action_status {requestId}`: `pending`, `running`, `done` (+ ответ приложения), `failed`, `denied`, `expired`; можно спросить и из следующего задания того же окружения. Тот же вызов из того же чата, пока карточка ждёт, возвращает ту же карточку.
- Отказы: общий чат, чат под ним или задание `restricted` — ни списка, ни действий; чат только для чтения (`permissions.files: read`) — список есть, действий нет; модуль выключен или выключен человеком — его нет.
- Тест: `python -m pytest toolbox/tests/test_apps.py` (поддельный db.php на 127.0.0.1).

**Визитки объектов (1.12.0, Freedom F16b-1, SPEC §3.4a п. 11.3).** `obj_get {addr}` — визитка объекта `aiwb://` (чат, сообщение, проект) так, как её видит окружение задания: `kind`, `fn`, `status` (`live` или `tombstone` удалённого), `level` (1 — табличка, 4 — полная); на уровне 4 ещё `note`, `place` (чат сообщения, проект чата) и `abstract` чата (сводка секретаря, `state: proposed`, `stale`, `tainted`). `obj_about {addr, depth 1|2, limit}` — визитка, видимые связи (`type`, `base`, `state`; `proposed` — лишь предложение) с визиткой другого конца, при `depth: 2` — связи соседей, видимых полностью. Сервер: host ops `obj_job_get`/`obj_job_about` (`objstore-lib.php`), читатель — окружение задания из его строки, роли хозяина установки нет; задание общего чата (`restricted`) видит только свой чат. Недоступный адрес отвечает так же, как отсутствующий («no object … that this job may see»). Тест: `tests/test_apps.py`.

**«Всё про X» (1.14.0, Freedom F16c, SPEC §3.4a п. 4.4, 3.7).** `obj_search {addr, depth 1|2, limit}` — то, что даёт `obj_about`, плюс: связи отсортированы по весу `w` (0–1: подтверждённая человеком и пройденная им связь — 1, предложенная секретарём или агентом — 0.5 и тускнеет, если ею не пользуются; `rejected` не выдаётся) и список `keepers` — домашние хранители окружения (почта, календарь…), у которых лежат объекты и связи, которых серверу видеть нельзя. Сервер их не опрашивает и не сводит; с 1.15.0 это делает сам инструмент (см. историю 1.15.0): `obj_links` каждого хранителя через home-relay, свод по весу, `keepersAsked`/`keeperErrors`. Для адреса домашнего модуля приходит только хранитель (`x`, `keepers`), хвост адреса не читается и не сохраняется. Чтение агента вес не повышает. Задание общего чата (`restricted`) получает `keepers: []`, адрес домашнего модуля для него и для чужого окружения отвечает как неизвестный модуль. Host op `obj_job_search` (`objlinks-lib.php`), права те же, что у `obj_about`.

## Проверка безопасности (с 1.5.0)

Статический разбор кода инструмента (`security.py`, только stdlib): `.py` — через `ast`, `.ps1`, `.js`, `.mjs`, `.ts`, `.sh`, `.cmd`, `.bat` — регулярными выражениями по строкам (строки-комментарии пропускаются). Запуск — `scan`, а также в составе `check` (вся библиотека) и `commit` (коммитируемые инструменты). Ошибка (`error`) даёт код выхода 1, предупреждение (`warn`) только печатается.

| Правило | Уровень | Что ищет |
|---|---|---|
| `secret-literal` | error | ключи и токены в коде: блок PRIVATE KEY, AWS, GitHub, Google (API key, OAuth access/refresh, client secret), Anthropic, OpenAI, Slack, JWT; строка ≥ 12 символов с цифрами и энтропией ≥ 3,3 в переменной, ключе словаря или аргументе с именем password, secret, token, api_key и т. п. (заглушки `<...>`, `xxx`, `example`, `changeme`, пути, URL пропускаются) |
| `exec-remote` | error | `eval`/`exec`/`compile` или `subprocess` от результата `requests`/`urlopen`/`httpx` (и переменных, которым он присвоен); `curl … \| sh`, `iwr … \| iex`, `iex (… DownloadString/iwr)`, `eval(await fetch…)` |
| `tls-off` | error | `verify=False`, `ssl._create_unverified_context`, `CERT_NONE`, `check_hostname=False`, `-SkipCertificateCheck`, `NODE_TLS_REJECT_UNAUTHORIZED=0`, `rejectUnauthorized: false`, `ignoreHTTPSErrors: true`, `--ignore-certificate-errors`, `curl -k/--insecure`, `wget --no-check-certificate` |
| `destructive` | error | `shutil.rmtree`, `rm -rf`, `Remove-Item -Recurse` по буквальному корневому пути (корень диска, `C:\Users[\имя]`, `/home`, `~`, `G:\My Drive[\AI-Workbench]`) |
| `host-not-allowed` | warn | хост в URL-строке кода вне `ALLOWED_HOSTS` (`security.py`: localhost, свой сайт — `site.url` из install.json или `AIWB_SITE_URL` вместе с родительским доменом, плюс список `AIWB_ALLOWED_HOSTS` через запятую; Google, GitHub, Anthropic/claude.ai, OpenAI/chatgpt.com, LinkedIn, WhatsApp, PyPI/npm, пространства имён XML) и вне `allowed_hosts` инструмента; совпадение по суффиксу домена; адреса с подстановкой (`https://{host}`) не оцениваются |
| `write-outside` | warn | запись (`open(..., "w/a/x")`, `write_text/bytes`, `shutil.copy*/move`, `os.replace/rename`, `writeFileSync`, `Out-File`/`Set-Content`) по буквальному абсолютному пути вне `C:\AIWorkbench`, `G:\My Drive\AI-Workbench\{projects,transport,backups,lab}`, `%TEMP%` и `%LOCALAPPDATA%\AIWorkbench*` текущего пользователя; запись в папку самого инструмента (`Path(__file__)…`). Пути из аргументов и переменных окружения не проверяются |
| `shell-injection` | warn | `subprocess.*(shell=True)` и `os.system`/`os.popen` с собранной (не буквальной) командой |
| `dynamic-exec` | warn | `eval`/`exec`/`compile` не буквального кода, `eval(...)`/`new Function` в JS, `Invoke-Expression`/`iex` в PowerShell |
| `unsafe-deserialize` | warn | `pickle`/`marshal`/`dill` `load(s)`, `yaml.load` без `SafeLoader` |
| `exception` | error | исключение в SKILL.md без причины (< 10 символов) или с неизвестным правилом |
| `stale-exception` | warn | исключение, которому не соответствует ни одна находка |

Исключения и разрешённые хосты — во frontmatter `SKILL.md` инструмента (строки с отступом обычный разбор frontmatter пропускает):

```
allowed_hosts: [portal.example.org, api.example.com]
security:
  - rule: write-outside        # id правила
    file: tool.py              # необязательно: glob относительно папки инструмента
    match: .ssh                # необязательно: подстрока строки кода или описания находки
    reason: зачем это нужно и почему безопасно
```

Одно исключение снимает все подходящие находки; `scan -v` показывает и снятые находки с причиной.

## Ограничения

- Frontmatter разбирается построчно (`key: value`), без YAML: значения в одну строку; исключение — блок `security:` (список с отступом).
- Проверка безопасности эвристическая: адреса и пути, собранные во время работы (аргументы, переменные окружения, подстановки), не оцениваются; код вне `.py/.ps1/.js/.mjs/.ts/.sh/.cmd/.bat` (например, JSON, Markdown) не читается.
- Блок в `CLAUDE.md` обновляется, только если маркеры уже есть в файле. В `AGENTS.md` без маркеров блок «Current tools:» с маркерами дописывается в конец один раз.

## История

- 1.15.0 — 2026-12-01 — Freedom F16c-хвост: `obj_search` (и `obj_about`, если в ответе есть `keepers`) сам опрашивает домашних хранителей — только модули, у которых `app_list` объявляет агентское действие `obj_links` (via home-relay, не outward), тем же путём и с теми же правами, что `app_action` (`_relay_action`); каждый хранитель в своём потоке с тайм-аутом 25 с. Его связи вливаются в `links` (`source: keeper`, `keeper`, `other.addr`; состояние, вес и происхождение как у хранителя; отклонённые и удалённые отбрасываются; берутся только поля связи — адреса, тип, состояние, `by`, `w`, без текстов, `tainted`/`sensitive` не выдаются), список пересортирован по весу. `keepersAsked` — кого спросили, `keeperErrors` — кто не ответил или ответил ошибкой (сбоем инструмента это не считается). Только для адреса, по которому сервер дал визитку; задание `restricted` никого не опрашивает. Тест `tests/test_keepers.py`.
- 1.15.1 — 2026-12-01 — ревью Codex K11a: свод хранителей не выдаёт обрезанный ответ за полный. Инструмент просит `obj_links` с `live: true` (хранитель отбрасывает `rejected` до лимита) и сохраняет признак `more` хранителя; хранитель старого выпуска (в ответе нет `more`) при ответе ровно в `limit` строк считается возможно неполным (`more: true`). Хранитель concierge-mail 0.22.4 отдаёт новые связи первыми, читает limit+1 и возвращает `more`/`cursor`. Тесты: 31 связь с настоящим хранителем, старый хранитель.
- 1.14.0 — 2026-11-30 — Freedom F16c: MCP-инструмент `obj_search {addr, depth, limit}` — «всё про X»: визитка, видимые связи сервера по весу `w` (отклонённые не выдаются) и `keepers` — домашние хранители, которых агент опрашивает сам (сервер их не сводит); для адреса домашнего модуля — только хранитель, адрес на сервере не хранится. host op `obj_job_search`; `obj_about` и `obj_links` теперь отдают `w`. Обратная совместимость.
- 1.13.0 — 2026-11-29 — Freedom F16b-2: `obj_get` с `follow` (переход по `redirect_to` удалённого объекта к тому, что его заменило, с проверкой прав на каждом шаге, не больше 16 шагов); в описании уровни 1–3 и статус `closed` (закрытая дверь).
- 1.12.0 — 2026-11-29 — Freedom F16b-1: MCP-инструменты `obj_get` (визитка объекта `aiwb://` по правам окружения задания: уровень, табличка или полная карточка с `note`, `place`, `abstract` чата) и `obj_about` (визитка и видимые связи на 1–2 шага) — `db.php` host ops `obj_job_get`/`obj_job_about`, читатель — окружение задания из его строки, без роли хозяина установки; задание общего чата видит только свой чат. Недоступный адрес отвечает так же, как отсутствующий.
- 1.11.0 — 2026-11-27 — Relay outward actions stage private immutable proposals and return pending only after authenticated worker acknowledgement. Arguments remain encrypted; Run is a user-only flow. app_action_status retrieves the durable outcome using a fresh ephemeral key, including from a later job. Requires approvalProtocol 1; missing capability fails closed. Unknown execution outcomes are never retried automatically.

- 1.10.0 — 2026-11-27 — `app_action` discovers transport before sending arguments. Actions marked `via: home-relay` use the installed module's Python envelope client and `app_relay_status/app_relay_call`; arguments and results stay encrypted in transit through the site. Requires updated home-relay and Python cryptography on that executor (`AIWB_MODULES_DIR`, otherwise `%LOCALAPPDATA%/AIWorkbench/modules`). Relay outward actions fail closed until the proposal/preview/grant protocol is available; legacy direct actions keep Run/Decline. No automatic retry after an ambiguous outcome.

- 1.9.0 — 2026-11-23 — Freedom F14b-2: outward-действие возвращает карточку «Waiting for you» (`pending` + `requestId`) вместо отказа; новый инструмент `app_action_status`.
- 1.8.0 — 2026-11-23 — Freedom F14b-1: инструменты MCP `app_list` и `app_action` (`apps.py`) — действия приложений Freedom для агента через `db.php` с id задания; outward-действия отказываются.
- 1.7.0 — 2026-11-12 — Freedom F10: инструменты модулей — команды `install --from`, `module --state`, `modules`; `modstate.py` (файл `tool-modules.json` рядом с install.json); `mcp_server.py` отказывает инструментам выключенного модуля, блок CLAUDE.md/AGENTS.md их не показывает; `AIWB_CLAUDE_MD`/`AIWB_AGENTS_MD` для тестов. Без файла состояния поведение прежнее.
- 1.6.2 — 2026-11-12 — Freedom: в коде нет личных имён — свой домен в `ALLOWED_HOSTS` берётся из install.json (`site.url` и родительский домен; `AIWB_SITE_URL`, `AIWB_ALLOWED_HOSTS`), разрешённые папки записи — из `%LOCALAPPDATA%` текущего пользователя, папка hz.py — `AIWB_HZ_DIR` или `~/.ssh` (исключение `write-outside` для неё больше не нужно), Python для hz.py — anaconda, если есть, иначе текущий. Результат `scan` у владельца прежний.
- 1.6.1 — 2026-11-11 — `mcp_server.py`: в `requires` проверяются как Python-модули только голые pip-спецификации (`openpyxl`, `pint>=0.20`); описания программ («node 22+», «Microsoft Edge», «playwright (npm, local)») больше не делают инструмент «недоступным»; запятые внутри скобок и кавычек не режут элемент списка. Повод: S2, `tool_run browser-agent` с Site через relay отвечал «missing python modules: node 22+…».
- 1.6.0 — 2026-11-01 — команда `archive <имя> -m <причина>`: перенос в `_archive/<имя>` с записью в «Историю» и коммитом (для предложений «archive» ночного прохода по заданиям, схема 15).
- 1.5.0 — 2026-11-01 — проверка безопасности инструментов (`security.py`): команда `scan`, `check` проверяет всю библиотеку, `commit` не коммитит инструмент с ошибками; правила secret-literal, exec-remote, tls-off, destructive (error), host-not-allowed, write-outside, shell-injection, dynamic-exec, unsafe-deserialize (warn); исключения `security:` и `allowed_hosts` в SKILL.md. `mcp_server.py` не читает строки frontmatter с отступом. Первый прогон по 35 инструментам: 0 ошибок, 14 предупреждений; 13 сняты `allowed_hosts` (job-boards, aiwb-backup-check, sap-hr), 1 — исключением (файл задания hz.py).
- 1.4.1 — 2026-10-31 — `commit`: перед обновлением зеркала снимает «фантомные» изменения (Google Drive меняет метаданные файлов, git показывал неизменённые файлы как M, и агенты принимали это за чужие правки); при реальных отличиях зеркало не трогается.
- 1.4.0 — 2026-10-17 — MCP-сервер `mcp_server.py` (stdlib, Python 3.9+): инструменты `tool_list`, `tool_help`, `tool_run`; зарегистрирован как `aiwb-tools` у Claude Code и Codex на домашнем ПК и у агента сайта. Команда `site-sync` (и автоматически после `commit`) публикует закоммиченную библиотеку в `~/co-agent/tools` на хостинге. Поле `platform: windows` в SKILL.md помечает инструменты, недоступные на сайте. Код — корпоративная модель.
- 1.3.0 — 2026-10-16 — рабочая копия библиотеки — `C:\AIWorkbench\tools` (локальный диск, `origin` — GitHub); `G:\My Drive\AI-Workbench\tools` — зеркало для запуска. `new`, `check`, `index`, `commit` работают в локальной копии, откуда бы ни был запущен `toolbox.py`; после `commit` зеркало догоняется (`fetch` + `merge --ff-only`). Переменные `AIWB_TOOLS`, `AIWB_TOOLS_MIRROR`.
- 1.1.0 — 2026-10-15 — `commit` отправляет `main` в `origin` (репозиторий библиотеки на GitHub, приватный), перед этим удаляет `desktop.ini` из `.git/refs` и `.git/logs`.
- 1.0.0 — 2026-10-15 — первая версия.

- 1.16.0 — obj_get/about/search resolve private module cards through the live job-authorized home keeper obj_get action; no private locator crosses the server.

- 1.16.1 — private card routing checks the declared read-only obj_get action; old home keepers preserve the server route. Server module searches retain requested depth and limit.
- 1.17.0 — Freedom F16d.1 (SPEC §3.4c): (a) `_keeper_links`: the other end of a keeper's link is the one that is neither `addr` nor inside it (`addr/msg/…`, `addr@…`), so the links of a chat's messages show the file/page, not the message; (b) new command `python apps.py catalog-bind --module files|web [--limit N]` (inside an agent job, `AIWB_JOB_ID`): reads the register's candidates (host op `catalog_job_list`, kind file / web, 20 evidences, page by page), sends them in batches to the keeper's `catalog_bind` (`items` = JSON array in a string, ≤ 65 536 characters); evidences without an address are skipped, over 20 are counted; the keeper decides, the site learns nothing. The keepers `files` and `web` (modules/files, modules/web) are the first with the full pair `obj_get` + `obj_links`; test `tests/test_home_keeper_cards.py` (real keepers behind a synthetic relay), `tests/test_catalog_bind.py`.
- 1.17.1 — `catalog-bind`: the route of the keeper is looked up once per run (not by every batch), a non-numeric `count` of a candidate no longer breaks the run.
- 1.18.0 — 2026-12-05 — app_list/app_action/obj_* в задании члена семьи: вместо keyring (закрыт для member) — канал приложений Bridge 1.25.0 (`AIWB_APP_PIPE` + `AIWB_JOB_NONCE`), Bridge проверяет задание и вызывает сайт своим ключом; ключ хоста члену семьи не передаётся. Тест `tests/test_member_broker.py`.

## 1.17.3 - private object search

obj_about asks all authorized home keepers for private starting addresses, including legacy mail without obj_get; depth two follows at most ten neighbors with independent access checks.

- 1.17.4 — filter hidden/unresolved neighbors and second-hop edges before exposing addresses; only full cards expand, explicit legacy mail route retained.

- 1.17.5 — apply endpoint visibility to core starts, exact child sources and every returned graph depth.
