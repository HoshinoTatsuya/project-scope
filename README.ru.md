# @hoshinotatsuya/project-scope

[![npm](https://img.shields.io/npm/v/@hoshinotatsuya/project-scope.svg)](https://www.npmjs.com/package/@hoshinotatsuya/project-scope)
[![CI](https://github.com/HoshinoTatsuya/project-scope/actions/workflows/ci.yml/badge.svg)](https://github.com/HoshinoTatsuya/project-scope/actions/workflows/ci.yml)

[English](README.md) · [Изменения](CHANGELOG.md)

Один запрос, в котором забыли `WHERE tenant_id = …`, возвращает строки чужих арендаторов, а row-level security,
написанная вручную как страховка, имеет тихие дыры; этот пакет генерирует политики, задаёт арендатора только на
одну транзакцию и на старте проверяет базу на эти дыры.

```sh
pnpm add @hoshinotatsuya/project-scope @hoshinotatsuya/pg-runtime drizzle-orm pg
```

<!-- example: examples/first-screen.ts -->
```ts
import { defineProjectScope, scopePolicySql, withScope } from '@hoshinotatsuya/project-scope';
import { drizzle } from 'drizzle-orm/node-postgres';
import { pgTable, uuid } from 'drizzle-orm/pg-core';
import type { Pool } from 'pg';

const tenants = defineProjectScope({
  setting: 'app.tenant_id', column: 'tenant_id', columnType: 'uuid', tables: ['invoices'],
});
const invoices = pgTable('invoices', { id: uuid('id').primaryKey(), tenantId: uuid('tenant_id').notNull() });

// In a migration: ENABLE + FORCE RLS, a policy that sees zero rows without a context, REVOKE TRUNCATE.
export const migrationSql = scopePolicySql(tenants);
// The query forgot `WHERE tenant_id = …` and still returns only this tenant's invoices.
export const listInvoices = (pool: Pool, tenantId: string) =>
  withScope(drizzle({ client: pool }), tenants, tenantId, (tx) => tx.select().from(invoices));
```

Вызовите `assertScopeReady(pool, tenants)` на старте: он не даст приложению подняться с ловушками 1, 2, 3 и 5
[ниже](#ловушки-rls-которые-проверяются-на-старте). Ловушка 4 — свойство кода, а не каталога: сессионный `SET`
проверка видит, только если его значение уже лежит на соединении, которое ей досталось, а защищает от него
`withScope`.

Не на drizzle или вообще не на Node? Та же проверка запускается командой против базы, которую построили ваши
миграции (Prisma, Kysely, Flyway, Django, Go), с отчётами JSON и SARIF для CI ([CLI](#cli-project-scope-check)):

```sh
# DATABASE_URL — вход роли приложения без пароля; PGPASSWORD — из хранилища секретов
npx @hoshinotatsuya/project-scope@0.8.0 check --config scope.json --sarif-file project-scope.sarif
# код 0 — готово, 10 — находки, 11 — не удалось определить, 3 — нет соединения, 2 — неверный вызов
```

## Почему не X?

| Вместо project-scope | Что у него лучше | Что остаётся на вас |
|---|---|---|
| `WHERE tenant_id = …` в каждом запросе | ни ролей, ни политик, ни возможностей базы; планировщик видит фильтр; работает с любой базой и за любым пулером | один запрос, отчёт или скрипт без фильтра читает или меняет чужие строки, и база этому никак не мешает. Пакет оставляет ваш `WHERE` и добавляет за ним проверку в базе |
| политики, написанные вручную ([`CREATE POLICY`](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)) | никаких зависимостей; политика любой формы, в том числе по пользователю | [ловушки ниже](#ловушки-rls-которые-проверяются-на-старте): владелец таблицы и суперпользователь обходят политики, политика, терпимая к пустому контексту, отдаёт все строки, сессионный `SET` переживает транзакцию, представление суперпользователя и внешние ключи идут в обход RLS. Postgres сам ничего из этого не перепроверяет |
| [RLS в стиле Supabase](https://supabase.com/docs/guides/database/postgres/row-level-security) с `auth.uid()` | политика знает пользователя, а не только арендатора, то есть это ещё и авторизация; сделано для клиентов, которые ходят в базу напрямую с JWT пользователя | из своего бэкенда утверждения JWT кто-то должен задавать на каждую транзакцию ([документация drizzle по RLS](https://orm.drizzle.team/docs/rls) показывает для этого обёртку с `set_config(…, true)`; её пример вклеивает токен в текст SQL через `sql.raw` — передавайте его параметром); `auth.uid()` равен `null` для JWT без `sub`; роль `service_role` секретного ключа имеет `bypassrls`; представления обходят RLS без `security_invoker = true` (все четыре пункта — со страницы Supabase). Этот пакет — для серверного кода на node-postgres и пользователей не знает: авторизация остаётся на вас |
| тесты и линты политик: [pgTAP](https://pgtap.org/documentation.html) (`policies_are()`, `policy_roles_are()`, `policy_cmd_is()`, `is_superuser()`), [pgsql-test](https://github.com/constructive-io/constructive/tree/main/postgres/pgsql-test) (переключение роли для RLS в тестах на Node, `.setContext()`), [splinter](https://github.com/supabase/splinter) Supabase (SQL за его советниками) | без привязки к драйверу и ORM; pgTAP — стандарт тестов Postgres с 2009 года; splinter проверяет больше каталога (функции, расширения, производительность) | тест проверяет то, что в него записали, а линт сообщает: ни один не останавливает старт, и ни один не смотрит FORCE, владельца таблицы, роль сессии с `BYPASSRLS`, внешние ключи между арендаторами и `TRUNCATE` (в `splinter.sql` нет `relforcerowsecurity`). `assertScopeReady` смотрит, при старте |
| [pgrls](https://github.com/pgrls/pgrls), линтер RLS (Python) | проверяет в каталоге гораздо больше, чем проверка здесь: 68 правил, среди них отсутствие FORCE, роли с `BYPASSRLS` и роли, которые могут в них переключиться через `SET ROLE`, представления, функции `SECURITY DEFINER`, партиции и внешние ключи; часть находок исправляет сам, оценивает изменения политик между двумя схемами, пишет SARIF, есть помощники для тестов на pytest и Node. Если нужен только линтер в CI, берите его | работает в CI или вручную: ставить арендатора на каждую транзакцию и отказываться стартовать под небезопасной ролью остаётся приложению, и правила про право `TRUNCATE` у него нет. Запуск 2026-12-22 (0.57.1, PostgreSQL 17.11) на базах из [`repro/`](repro/README.md): отсутствие FORCE, терпимую политику и обычное представление он находит без настройки; правило про внешние ключи смотрит только на роли `anon` и `PUBLIC`, пока не указать роль приложения, а с ней ругается и на составной ключ, который проблему исправляет |
| [rlsgrid](https://github.com/matte97p/rlsgrid), фаззер RLS (Python) | создаёт искусственных арендаторов и пробует читать и менять строки одного из сессии другого, то есть проверяет, что политики делают, а не как написаны | проверка в CI на тестовой базе, а не в работающем приложении (по README, прочитан 2026-12-22, здесь не запускался) |
| собственная поддержка RLS в drizzle (`pgPolicy`, `.enableRLS()`; [документация](https://orm.drizzle.team/docs/rls)) | политики лежат рядом с таблицей, drizzle-kit их генерирует | `FORCE ROW LEVEL SECURITY` и `REVOKE TRUNCATE` (страница drizzle про RLS FORCE не упоминает; гейт миграций отмечает форму drizzle-kit без него, [`migration-scope-violations.spec.ts`](src/gate/migration-scope-violations.spec.ts)) и установка контекста. `scopePgPolicies(scope)` даёт те же политики объектами drizzle |

Ставить арендатора на транзакцию через `set_config(…, true)` давно умеют [PostgREST](https://docs.postgrest.org/en/stable/references/transactions.html)
и [PostGraphile](https://postgraphile.org/postgraphile/5/security); каталог в CI
проверяют линтеры. Пакет соединяет это в приложении: арендатор ставится только на одну транзакцию, каталог проверяется
при старте для той роли, под которой приложение действительно работает, и есть гейт миграций.

## Воспроизвести самому

Для каждой ловушки ниже есть скрипт: он показывает её на одноразовых PostgreSQL и PgBouncer (ДО: настройка, как в
учебниках по RLS), а затем — как её закрывает этот пакет (ПОСЛЕ), со строками, которые читает каждая сторона:
`sh repro/run.sh` (нужны Docker, Node.js 24 и pnpm). Что делает каждый скрипт и его настоящий вывод —
[repro/README.md](repro/README.md) (на английском).

## Ловушки RLS, которые проверяются на старте

Каждую ловушку воспроизводит на настоящем Postgres спека по ссылке, под ролью приложения без суперправ, которая
владеет таблицами (самая строгая раскладка).

1. **Владелец таблицы обходит свои политики.** Один `ENABLE ROW LEVEL SECURITY` на владельца не действует: владельцы
   таблиц обычно тоже обходят row security ([документация Postgres](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)),
   а роль, выполнившая миграции, обычно и есть владелец. `scopePolicySql` добавляет `FORCE ROW LEVEL SECURITY`;
   `assertScopeReady` сообщает владельцу `owner-without-force`, а роли с `GRANT` — `rls-not-forced`
   ([`assert-scope-ready.db.spec.ts`](src/ready/assert-scope-ready.db.spec.ts), «without FORCE: …»).
2. **Тесты под суперпользователем зелёные по неправильной причине.** Суперпользователь (и любая роль с `BYPASSRLS`)
   видит все строки, что бы ни говорили политики, поэтому набор проверок изоляции под `postgres` ничего не
   доказывает. Спека показывает, что суперпользователь без контекста читает все три строки, а роль приложения —
   ни одной, и что `assertScopeReady` отказывает с `superuser` и `bypass-rls` («under a superuser the isolation is
   not checked: …» в том же файле). Проверяйте не только
   чтение, но и запись: рукописная политика с `WITH CHECK (true)` прячет чужие строки, но даёт области A вставить строку
   области B; такая вставка обязана падать с `42501`.
3. **Политика, которая без контекста отдаёт всё.** `current_setting('app.tenant_id', true)` равен `NULL` в новой
   сессии и `''` после того, как его задала транзакция этой сессии
   ([`isolation.db.spec.ts`](src/context/isolation.db.spec.ts), «an empty text scope does not match …»). Политика,
   написанная с поправкой на это, например `USING (current_setting('app.tenant_id', true) IS NULL OR tenant_id = …)`,
   отдаёт запросу без контекста все строки. Сгенерированная политика сравнивает через
   `NULLIF(current_setting(…, true), '')`, поэтому без контекста запрос читает ноль строк, а любая запись
   отклоняется (`42501`; «without context — zero rows and a write refusal» в `isolation.db.spec.ts`), а
   `assertScopeReady` отвечает `policy-mismatch` и на терпимую форму, и на пять других почти правильных («the wrong
   policy: …» в `assert-scope-ready.db.spec.ts`).
4. **Сессионный `SET` отдаёт арендатора следующему пользователю соединения.** `SET app.tenant_id = …` без `LOCAL`
   остаётся на соединении пула, а за PgBouncer в transaction mode попадает в транзакцию чужого клиента.
   `withScope` задаёт значение через `set_config(…, true)` только на транзакцию; сессионное значение, найденное на
   старте, — `context-outside-transaction` («a scope context outside a transaction …» в
   `assert-scope-ready.db.spec.ts`), а под настоящим PgBouncer сессионный `set_config` внутри работы отклоняется
   до отправки ([`pgbouncer.pooler.spec.ts`](src/context/pgbouncer.pooler.spec.ts), `pnpm test:pgbouncer`).
   Код проверка при старте не видит: на старте ещё не выполнился ни один запрос, и приложению, которое шлёт
   сессионный `SET` в каждом запросе, она отвечает `ready` ([`repro/04`](repro/04-session-set-under-pgbouncer.mjs)
   показывает оба ответа). От такого кода защищает `withScope`, и только работу, которая идёт внутри него; `SET`,
   отправленный через пул мимо `withScope`, пакету не виден. PgBouncer умеет закрыть это у себя:
   [`server_reset_query_always = 1`](https://www.pgbouncer.org/config.html) выполняет `server_reset_query` (по
   умолчанию `DISCARD ALL`) после каждой транзакции — ценой лишней команды на транзакцию и всего сессионного
   состояния.
5. **Представление, владелец которого обходит RLS, и внешние ключи идут в обход RLS.** Представление выполняется
   с правами владельца, если нет `security_invoker = true` (PostgreSQL 15+): у суперпользователя (миграции часто
   идут под ним) оно показывает все строки, у роли, которая подчиняется политикам, — фильтрует, пока
   `ALTER VIEW … OWNER TO` не передаст его другой роли ([`repro/05`](repro/05-view-and-foreign-key.mjs) показывает
   все три случая). Поэтому проверка отказывает на любом представлении без `security_invoker` над данными области,
   которым не владеет роль сессии, кто бы ни владел им сейчас. А
   проверки ссылочной целостности — уникальность, первичные и внешние ключи — всегда обходят row security ([документация Postgres](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)).
   `assertScopeReady` сообщает `view-not-invoker` (цепочка представлений судится целиком), `materialized-view` и
   `foreign-key-across-scopes` для внешнего ключа между таблицами области без пары колонок области
   ([`catalog.db.spec.ts`](src/ready/catalog.db.spec.ts)). У такой пары называйте колонку, которую обнуляет `SET NULL`:
   `ON DELETE SET NULL (document_id)`. Без списка обнуляется и колонка области, и удаление падает на её `NOT NULL`
   (`23502`).
6. **Внешний ключ, добавленный после FORCE, не сверяется с уже лежащими строками.** `ADD CONSTRAINT … FOREIGN KEY`,
   `VALIDATE CONSTRAINT` и любая другая команда, проверяющая ключ, читают строки от имени роли, которая их выполняет. Владелец таблицы без контекста области не
   видит ни одной, поэтому Postgres отмечает ключ проверенным, даже если строки его нарушают, и по каталогу этого не
   видно: `assertScopeReady` отвечает «готово». Добавляйте ключ до `scopePolicySql` или снимайте FORCE на время проверки
   ([как](#внешние-ключи-на-уже-защищённых-таблицах)); тихую форму отвергает гейт миграций
   ([`unchecked-keys.db.spec.ts`](src/gate/unchecked-keys.db.spec.ts) сверяет его с сервером по каждой форме).

Полный список проверок старта — в разделе [«Как подключить»](#как-подключить) (таблица кодов `SCOPE_PROBLEM`);
гейт покрытия находит большую часть этих ошибок в схеме и миграциях до того, как они доберутся до базы, но читает он
текст: [часть из них](#что-знает-только-проверка-при-старте) видит только проверка при старте. В CI нужны обе: гейт и
`project-scope check` на базе, собранной из миграций.

## Что делает пакет

- Генерирует SQL миграции для каждой таблицы области: ENABLE + FORCE RLS, политика с `USING` и `WITH CHECK`,
  необязательная политика роли обслуживания, `REVOKE TRUNCATE` ([«Как подключить»](#как-подключить)).
- Выполняет вашу работу drizzle с арендатором, заданным только на эту транзакцию, отклоняет конфликтующие
  вложенные области и смену контекста внутри работы ([«Как подключить»](#как-подключить)).
- Пускает обслуживающие задачи ко всем арендаторам только под отдельной ролью и с записанной причиной
  ([«Как подключить»](#как-подключить)).
- Проверяет каталог на старте и отказывает со всеми найденными проблемами, а не «готово», если определить не
  удалось ([«Как подключить»](#как-подключить)).
- Выполняет ту же проверку без drizzle и без вашего кода: на одной сессии любого драйвера (`checkScopeCatalog`,
  вход `/check`, без зависимостей от пакетов) и командой `project-scope check` с отчётами JSON и SARIF для CI
  ([CLI](#cli-project-scope-check)).
- Проверяет схему drizzle и каждую миграцию в CI: каждая таблица с колонкой области есть в списке и защищена с той
  миграции, которая её создала ([«Как подключить»](#как-подключить)).
- Читает папки миграций drizzle-kit, Flyway, golang-migrate и dbmate в том порядке, в каком их применяют сами
  инструменты ([«Проверка»](#проверка)).
- Работает с drizzle-orm 0.45 и 1.0, PostgreSQL 15–19, за PgBouncer в transaction mode
  ([«Требования»](#требования-drizzle-orm-045-и-10)).

## Содержание

- [Обзор](#обзор) · [Установка](#установка) · [Чего это НЕ делает](#чего-это-не-делает)
- [Как подключить](#как-подключить) · [CLI](#cli-project-scope-check) · [Цена](#цена) · [Перевод существующих таблиц](#перевод-существующих-таблиц)
- [Требования: drizzle-orm 0.45 и 1.0](#требования-drizzle-orm-045-и-10) · [Проверка](#проверка)

## Обзор

Изоляция данных по области — проекту, арендатору, организации (имя колонки и параметра настраивается) — на row-level security Postgres как **второй рубеж** поверх `WHERE project_id = …` в коде. Один забытый фильтр перестаёт быть утечкой чужих строк: запрос видит и пишет только строки области своей транзакции.

| Что | Чем |
|---|---|
| Политики для миграций: ENABLE + FORCE RLS, политика с USING и WITH CHECK (без контекста — ноль строк и отказ записи), политика роли сквозного доступа (все строки — только без контекста), отзыв TRUNCATE | `scopePolicySql(scope)`, для drizzle-kit — `scopePgPolicies(scope)` (вход `/drizzle`) |
| Контекст области только на транзакцию (`SET LOCAL`), вложенная другая область — отказ, смена контекста внутри работы — отказ и откат | `withScope(db, scope, id, work)` поверх `transactionKeepingFailure` из `@hoshinotatsuya/pg-runtime` |
| Сквозной доступ для обслуживающих задач — только отдельной ролью и с причиной | `withCrossScope(db, scope, { reason }, work)` |
| Проверка на старте — один проход по каталогу: всё, что касается данных области, а не только таблицы списка | `assertScopeReady(pool, scope, options?)` |
| Та же проверка на сессии любого драйвера и командой для CI (JSON, SARIF) | `checkScopeCatalog(session, scope)` (вход `/check`); `npx @hoshinotatsuya/project-scope check` |
| Гейт покрытия схемы и миграций — функции, без раннера тестов | `evaluateScopeCoverage`, `schemaScopeViolations`, `migrationScopeViolations`, `readMigrationFiles` (вход `/gate`) |
| Тот же гейт как спека jest | `scopeCoverageGate({ scope, schema, migrations })` (вход `/gate/jest`) |


## Установка

```sh
pnpm add @hoshinotatsuya/project-scope @hoshinotatsuya/pg-runtime drizzle-orm pg
pnpm add -D @types/pg   # необязательно, для TypeScript
```

Peer-зависимости: `@hoshinotatsuya/pg-runtime` `^0.7.1 || ^0.8.0 || ^0.9.0 || ^0.10.0 || ^0.11.0 || ^0.12.0 || ^0.13.0 || ^0.14.1` (одна копия на процесс: вложенность транзакций распознаётся через неё; с drizzle-orm 1.0 — 0.10.0 и новее), `drizzle-orm` `>=0.45.2 <0.46 || >=1.0.0-rc.6 <2` ([обе линии](#требования-drizzle-orm-045-и-10)), `pg` `^8.18.0`, `@jest/globals` `>=29` (необязательна, только для входа `/gate/jest`), `@types/pg` `>=8.15.0` (необязательна). Node.js ≥ 24, PostgreSQL 15–19.

С 0.6.0 `drizzle-orm` и `@hoshinotatsuya/pg-runtime` — необязательные peer-зависимости: они нужны корневому входу,
`/drizzle` и `/gate`, а `/check` и CLI их не загружают. Цена: менеджер пакетов больше не предупреждает, если
проект на drizzle забыл pg-runtime, — импорт корневого входа без неё падает при загрузке и называет её. Только
проверка (проект на Prisma, Kysely или не на Node): `npx @hoshinotatsuya/project-scope@0.8.0 check …` не требует
установки, для API в процессе хватает `pnpm add @hoshinotatsuya/project-scope pg`. Входы: корневой, `/check`,
`/drizzle`, `/gate`, `/gate/jest`, `/schema/report.v1.json` (JSON Schema отчёта CLI) и команда `project-scope`.

Все примеры кода, помеченные как примеры, — файлы каталога [`examples/`](examples): `pnpm typecheck` проверяет их против исходников пакета и сверяет, что README цитирует их дословно. Пример ниже прогнан на Postgres 17 под ролью приложения без суперправ, владеющей таблицами: `assertScopeReady` проходит, `listDocuments` отдаёт строки только своего проекта, запрос БЕЗ `WHERE` внутри `withScope` — тоже только их, без контекста — ноль строк, `withCrossScope` под ролью приложения — `CrossScopeRefusedError`.

## Чего это НЕ делает

- **Не заменяет авторизацию.** RLS отделяет области друг от друга, но не знает, кто их просит. Что проект `id` принадлежит пользователю запроса (BOLA/IDOR), проверяет вызывающий — ДО `withScope(db, scope, id, …)`. Подставив в `withScope` идентификатор из URL без проверки, вы получите ровно ту утечку, от которой защищались, только аккуратно отфильтрованную. Правила по пользователю можно положить поверх политики области политиками `AS RESTRICTIVE` (пользователь — в другой настройке транзакции, например через `localSettings`): проверка при старте отвергает только чужие **разрешающие** политики, а ограничивающая сужает строки области дальше ([`assert-scope-ready.db.spec.ts`](src/ready/assert-scope-ready.db.spec.ts), «per-user rules go on top as RESTRICTIVE policies …»).
- **FORCE действует и на ваши миграции данных.** После `scopePolicySql` `UPDATE`, `DELETE` или заполнение данных, которые выполняет владелец таблицы (или любая роль, подчинённая политикам) без контекста области, затрагивают ноль строк и не выдают ошибки, а оператор, который таблицу только читает, видит её пустой. Миграции данных — под ролью с `BYPASSRLS` (или по области с её контекстом), с проверкой числа строк; гейт отмечает такие операторы, пока файла нет в `dataMigrations` с причиной. Файл для роли с `BYPASSRLS` начинайте с `SET LOCAL row_security = off`: настройка ничего не обходит, но роль, подчинённая политикам, получит ошибку (`42501`) вместо нуля строк. Ошибка будет и при заданном контексте области, поэтому в файл, который выполняется по областям, эту строку не ставьте. `pg_dump` ставит её сам, поэтому под владельцем таблиц он останавливается с этой ошибкой: резервные копии снимайте под ролью с `BYPASSRLS`.
- **Не заменяет `WHERE`.** Фильтр в запросе остаётся: он делает намерение явным и даёт планировщику то же условие. Политика ловит место, где его забыли.
- **Не защищает от владельца схемы и от умысла.** Роль, владеющая таблицей, может выполнить `ALTER TABLE … DISABLE ROW LEVEL SECURITY` или вернуть себе TRUNCATE. Строже всего, когда миграции выполняет одна роль, а приложение работает под другой (только GRANT на таблицы); если это одна роль, FORCE обязателен (пакет его ставит, `assertScopeReady` проверяет), а `project-scope check`
предупреждает (`session-owns-table`; находка с `--fail-on-warnings`). Гейт миграций читает текст — это рубеж против ошибок, а не против умысла.
- **Не защищает от SQL-инъекции и от кода, выполняющего произвольный SQL.** Идентификатор области — своя
  настройка, и любой оператор сессии ставит через `set_config` чужую область без всяких привилегий. Политика
  останавливает запрос, где забыли `WHERE`, а не SQL, написанный, чтобы прочитать чужую область; `withScope` ловит
  контекст, оставленный изменённым к концу работы, а не изменённый и возвращённый обратно. Передавайте каждое
  значение параметром; где угроза — SQL-инъекция, модель, которую SQL сессии не переключит, — своя роль входа на
  область и политика по `current_user`.
- **Внутри действия внешнего ключа FORCE не действует.** Это поведение самого PostgreSQL: каскад (`ON DELETE CASCADE` и
  подобные) выполняется владельцем таблицы с выключенным FORCE, и строчный триггер `BEFORE`, сработавший в нём, читает и
  меняет строки всех областей. Если таблицами владеет роль приложения, его план без фильтра остаётся в соединении и
  обслуживает потом и прямые операторы, пока соединение не закроют. Проверка при старте такой триггер отвергает
  (`trigger-in-cascade`); сделайте его `AFTER`. С PostgreSQL 18 и триггер `AFTER`, запущенный действием внешнего ключа,
  выполняется от имени владельца таблицы, но с включённым FORCE: владелец не должен обходить RLS.
- **Динамический SQL роли приложения не читается.** Где таблицами владеет она, её же функция может снять защиту и вернуть
  обратно; проверка видит состояние между вызовами.
- **Проверка на момент запуска.** `assertScopeReady` судит каталог в ту минуту, когда выполняется. Миграцию,
  накатанную при работающем приложении (обычное представление, `NO FORCE`, `GRANT TRUNCATE`), она не увидит до
  следующего запуска: вызывайте её после каждой миграции (шаг после миграций, например `project-scope check` в
  конвейере деплоя, или проверка готовности следующего деплоя), а не только при старте процесса.
- **Не скрывает существование чужих строк через уникальность.** Уникальный ключ без колонки области (`id serial PRIMARY KEY`) отвечает области A, есть ли строка с таким ключом у области B: `INSERT` с чужим `id` — `23505`, `ON CONFLICT DO NOTHING` — `rowCount 0`. Изменить чужую строку через `ON CONFLICT DO UPDATE` нельзя (`42501`). Где существование — тайна, ключи — непредсказуемые (uuid) или с колонкой области. Внешние ключи между таблицами области — только парой колонок области (см. ниже), иначе они тот же оракул (`23503`) и каскады мимо RLS: это `assertScopeReady` и гейт ловят.
- **Код с правами владельца судится по тому, куда он может дойти.** `assertScopeReady` отказывает (`security-definer`), если сессия дотягивается до функции или процедуры `SECURITY DEFINER` (EXECUTE, триггер на таблице, которую она меняет, событийный триггер) и выполнено хотя бы одно: владелец обходит политики (суперпользователь, BYPASSRLS, член такой роли, роль сквозного доступа или член её); строки таблицы области открывает владельцу отдельная разрешающая политика; код называет отношение с незащищёнными данными области, доступное владельцу (материализованное представление, таблица вне списка). То же проверяется для функций и триггеров, до которых этот код доходит дальше, с правами, которые действуют в этой точке. Имена ищутся в тексте тела: упоминание в комментарии тоже считается, а тело с динамическим SQL или на языке, кроме `sql` и `plpgsql`, считается называющим всё. Функция, чей владелец проходит те же политики и ничего лишнего не читает, отказом не считается. Атрибуты владельца, которые для РОЛИ СЕССИИ — эскалация (`REPLICATION`, `CREATEROLE` ниже 16, встроенные роли файлов и программ сервера), для функции `SECURITY DEFINER` отказом не считаются: запросы её тела проходят политики области так же (проверено на сервере — `owner-rights.db.spec.ts`), а воспользоваться атрибутом может только тело, написанное для этого (`pg_read_file`, слот логического декодирования, `GRANT`), — такое тело гейт миграций видит по тексту, а каталог — нет.
- **Не покрывает обходы RLS самим Postgres вне каталога:** логическую репликацию и `pg_dump` под суперпользователем.
- **Не закрывает каналы, которые не проходят через строки таблиц области.** Ни проверка, ни гейт их не видят, и закрыть их проверкой нельзя — только устройством схемы:
  - **триггер-копия:** триггер роли приложения на таблице области, копирующий `NEW` в общую таблицу без колонки области, — область A читает там строки B (у владельца таблицы право TRIGGER есть всегда; то же — право TRIGGER на чужой таблице, поэтому оно и REFERENCES «доступом к строкам» не считаются); таблица без колонки области не судится вовсе, и `project-scope check` при такой копии отвечает «готово» — держите колонку области в каждой таблице с данными области (тогда таблица вне списка — находка `unlisted-table`);
  - **`pg_notify` из триггера** доставляет строки любой области всем слушателям канала;
  - **`pg_stat_activity`** показывает роли тексты запросов соседей ПОД ТОЙ ЖЕ ролью — литералы области B видны работе области A (передавайте значения параметрами, а не литералами; разные роли видят `<insufficient privilege>`);
  - **оценки планировщика:** `EXPLAIN` запроса с идентификатором чужой области показывает число её строк из
    статистики, хотя `pg_stats` сессии ничего не показывает;
  - **общая последовательность:** `serial` выдаёт области номер, по которому видно, сколько строк вставили
    остальные (ключи — uuid);
  - **существование ключа** через `REFERENCES` и уникальность (см. выше).
- **Причина сквозного доступа — не подпись.** Внутри `withScope` и `withCrossScope` её подмена — отказ и откат, но запрос мимо них (сырой пул) задаёт любой параметр. Триггер аудита, кроме причины, проверяет роль: `current_user = '<роль сквозного доступа>'`.
- **Уборка соединения возвращает его к состоянию после connect — в пределах pg-runtime.** Без пулера после каждой транзакции области соединение чистится `resetSession` pg-runtime (нужен ≥ 0.7.0, базовая линия `connect` по умолчанию): временные таблицы, курсоры WITH HOLD, сессионные параметры работы снимаются, а параметры, роль и `LISTEN`, с которыми соединение пришло в первую транзакцию с уборкой, восстанавливаются тем же запросом. `SET search_path`, `TimeZone`, `application_name`, `work_mem` из `pool.on('connect')` переживают `withScope` и `withCrossScope`, параметры стартового пакета (`options`, `application_name`) и `ALTER ROLE … SET` — тоже (проверено, `isolation.db.spec.ts`). Пакет `sessionBaseline` не передаёт: изоляцию держит снятие состояния работы, а не то, к чему соединение возвращается. Опция pg-runtime проходит через `withScope`/`withCrossScope` как есть: `sessionBaseline: 'defaults'` — прежняя уборка к значениям по умолчанию сессии. Пределы pg-runtime 0.7.0:
  - **свои параметры (`app.*`), заданные `SET` на connect, не восстанавливаются** — Postgres не показывает их в `pg_settings`, и после первой транзакции области их нет (проверено тем же набором). Задавайте их стартовым пакетом (`options: '-c app.x=…'`), на роль (`ALTER ROLE … SET`) или на транзакцию (`localSettings`);
  - обработчик connect, оставляющий на соединении временную таблицу, курсор WITH HOLD или сессионный advisory-лок, — отказ pg-runtime в первой транзакции до работы (уборка сняла бы их безвозвратно);
  - **под PgBouncer в transaction mode уборки нет** (pg-runtime её запрещает), и базовая линия клиента — то, что пулер держит за ним: параметры, о которых сервер сообщает клиенту (`TimeZone`, `application_name`, `DateStyle`, …; `search_path` — с Postgres 18). Остальные `SET` обработчика connect (`search_path` ниже 18, `work_mem`, `SET ROLE`) остаются на том серверном соединении, где выполнились: их видит сосед по пулеру, а сам клиент в следующей транзакции может получить чужие значения. Под пулером такие параметры — на роль или базу (`ALTER ROLE/DATABASE … SET`) или на транзакцию.
- **Под пулером в transaction mode временные таблицы работы — только `ON COMMIT DROP`.** Без пулера соединение после каждой транзакции области чистится целиком; под пулером уборка после COMMIT ушла бы на чужое серверное соединение, и pg-runtime её запрещает. Вместо неё pg-runtime ≥ 0.7.0 отказывает сам: `CREATE TEMP TABLE` без `ON COMMIT DROP`, сессионный `SET`, `set_config(…, false)` в любой форме, курсор WITH HOLD — `PoolerIncompatibleError` до отправки; временная таблица, созданная в обход текста (`EXECUTE` в DO, функция), — `SessionStateLeakError` сверкой после транзакции, но уже ПОСЛЕ COMMIT (`committed: true`): таблица остаётся на серверном соединении, и её видит сосед (проверено, `pgbouncer.pooler.spec.ts`). Свои параметры (`app.*`) сверка pg-runtime не видит — параметр области и причину сквозного доступа, заданные в обход текста, снимает сброс в конце работы (`resetAppSettings` pg-runtime ≥ 0.7.1, ниже).
- **Postgres 15–19.** Набор проходит на 15, 16, 17, 18 и 19; ниже 15 нет `security_invoker` представлений, и эти версии вне поддержки самого Postgres. Берите текущий минорный выпуск: 15.20, 16.16, 17.12 и 18.7 закрывают уязвимости, связанные с RLS ([примечания к 17.12](https://www.postgresql.org/docs/release/17.12/)). Пулер в transaction mode проверен настоящим PgBouncer 1.26.2 (образ закреплён по digest) перед Postgres 15, 16, 17, 18 и 19 (`pnpm test:pgbouncer`), горячая реплика — на 15, 16, 17, 18 и 19 (`pnpm test:replica`), сценарии [`repro/`](repro) проходят и на 19.0; CI идёт на закреплённых минорных выпусках 15.20, 16.16, 17.12, 18.7 и 19.0. Odyssey не проверялся.

## Как подключить

<!-- example: examples/scope.ts -->
```ts
import {
  assertScopeReady,
  defineProjectScope,
  SCOPE_COLUMN_TYPE,
  scopePolicySql,
  withCrossScope,
  withScope,
} from '@hoshinotatsuya/project-scope';
import { eq, lt } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { Pool } from 'pg';

// 1. The scope: which transaction setting carries the scope id, which column holds it, which tables it guards.
export const projectScope = defineProjectScope({
  setting: 'app.project_id', // transaction setting, `prefix.name`
  column: 'project_id', // the scope column in every listed table
  columnType: SCOPE_COLUMN_TYPE.uuid, // exactly the column type: uuid | text | varchar | bigint | integer
  tables: ['documents', 'comments'],
  maintenanceRole: 'app_maintenance', // optional: the only role allowed to see all scopes
});

// 2. Migration: ENABLE + FORCE RLS, the scope policy (USING and WITH CHECK), the maintenance policy,
// REVOKE TRUNCATE — for every table of the scope (or `{ tables: [...] }` for a new one).
export const migrationSql = [
  `CREATE TABLE documents (
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     project_id uuid NOT NULL,
     title text NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  'CREATE INDEX documents_project_id_idx ON documents (project_id)',
  `CREATE TABLE comments (
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     project_id uuid NOT NULL,
     document_id uuid NOT NULL,
     body text NOT NULL,
     UNIQUE (project_id, id)
   )`,
  'ALTER TABLE documents ADD UNIQUE (project_id, id)',
  // A foreign key between scope tables carries the scope column too, otherwise it bypasses RLS.
  'ALTER TABLE comments ADD FOREIGN KEY (project_id, document_id) REFERENCES documents (project_id, id)',
  scopePolicySql(projectScope),
].join(';\n');

const documents = pgTable('documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: uuid('project_id').notNull(),
  title: text('title').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// 3. Startup: fail closed if the role, the catalog or the policies do not isolate the scope.
export const startup = async (pool: Pool): Promise<void> => {
  await assertScopeReady(pool, projectScope); // throws ScopeNotReadyError listing every problem
};

// 4. Requests: the scope id lives only for one transaction (SET LOCAL). Check that the user may access the
// project BEFORE this call — RLS separates scopes, it does not know who is asking.
export const listDocuments = (pool: Pool, projectId: string) =>
  withScope(drizzle({ client: pool }), projectScope, projectId, (tx) =>
    // The WHERE stays: the policy catches the place where it was forgotten.
    tx.select().from(documents).where(eq(documents.projectId, projectId)),
  );

// 5. Maintenance across all scopes: only through a pool opened under the maintenance role, with a reason.
export const purgeOldDocuments = (maintenancePool: Pool, before: Date) =>
  withCrossScope(
    drizzle({ client: maintenancePool }),
    projectScope,
    { reason: 'retention: delete documents older than 90 days' }, // 10-1000 visible characters
    (tx) => tx.delete(documents).where(lt(documents.createdAt, before)),
  );
```

Таблица, колонка и роль — простые идентификаторы в любом регистре (`"Document"`, `"projectId"` у Prisma): в SQL они всегда уходят в кавычках, и имя в описании — ровно имя в базе. `setting` — нижний регистр. `setting`, оканчивающийся на `_maintenance` или `_cross_reason`, — отказ: так называются производные имена другой области. Две области на одной таблице с совпавшим `policyName` (`app.a_b` и `app_a.b`) — отказ сервера при миграции (`42710`), а не тихая подмена.

**Миграция** (SQL-файл или кастомная миграция drizzle-kit):

`scopePolicySql(projectScope)` — все таблицы области (так в примере выше); `scopePolicySql(projectScope, { tables: ['documents'] })` — одна новая таблица (или секция, наследник таблицы области). Роли сквозного доступа, добавленной к уже защищённой области, нужны только её политики: `scopePolicySql(projectScope, { policies: 'maintenance' })`, в CLI — `policies --maintenance-only` (полный текст упал бы с «policy already exists»). Незнакомый ключ параметров — отказ, как и в `defineProjectScope`.

Для каждой таблицы:

```sql
ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY "scope_app_project_id" ON "documents" AS PERMISSIVE FOR ALL TO PUBLIC
  USING ("project_id" = NULLIF(current_setting('app.project_id', true), '')::uuid)
  WITH CHECK ("project_id" = NULLIF(current_setting('app.project_id', true), '')::uuid);
CREATE POLICY "scope_app_project_id_maintenance" ON "documents" AS PERMISSIVE FOR ALL TO "app_maintenance"
  USING (NULLIF(current_setting('app.project_id', true), '') IS NULL)
  WITH CHECK (NULLIF(current_setting('app.project_id', true), '') IS NULL); -- только если задан maintenanceRole
REVOKE TRUNCATE ON "documents" FROM PUBLIC, CURRENT_USER;
```

Почему именно так:
- **`NULLIF(…, '')`.** `current_setting(…, true)` возвращает NULL, пока параметр в сессии не встречался, и `''` после того, как транзакция с ним закончилась. Оба значения сводятся к NULL, а `колонка = NULL` не истинно ни для одной строки: без контекста — ноль строк на чтении и отказ `42501` на записи, а не «всё». Сентинел «не задано» (NULL) не равен ни одному значению области.
- **WITH CHECK явно.** INSERT строки с чужим значением области и UPDATE, переносящий строку в чужую область, — отказ сервера.
- **FORCE.** Без него владелец таблицы политики не проходит, а роль приложения часто и есть владелец.
- **Одна разрешающая политика на роль.** Разрешающие политики складываются через OR: вторая (`USING (true)` «для отчётов») отменяет изоляцию. `assertScopeReady` отказывает, если на роль действует любая разрешающая политика, кроме политики области; гейт — если такая остаётся к концу истории миграций.
- **Роль сквозного доступа — все строки только БЕЗ контекста.** Её политика ложна, когда контекст области задан: та же роль внутри `withScope` видит одну область, а не все.
- **REVOKE TRUNCATE.** `TRUNCATE` политик не проходит: в работе одной области он стёр бы строки всех. Владелец может отозвать собственное право; остальные роли с `GRANT ALL` ловит `assertScopeReady` (`truncate-privilege`). `scopePolicySql` отзывает право у `PUBLIC` и у роли, которая выполняет миграцию; если у приложения своя роль с `GRANT ALL`, добавьте `REVOKE TRUNCATE ON … FROM <она>`.
- **Наследование — только между таблицами области.** Предок без колонки области (`documents INHERITS (entity)`) читает и меняет строки наследников по СВОИМ политикам, а `TRUNCATE entity` проверяет права только у него: роль приложения не должна иметь к нему прав (`inheritance-ancestor`), гейт такую связь не пропускает.
- **Каскад из общей таблицы.** `docs.author_id REFERENCES users ON DELETE CASCADE`: удаление общей строки из работы области A удаляет строки всех областей. Общую таблицу с каскадом в таблицы области меняет роль сквозного доступа, а у роли приложения права на её изменение нет — иначе `foreign-key-across-scopes`.
- **Внешний ключ между таблицами области — парой колонок области:** `FOREIGN KEY (project_id, parent_id) REFERENCES parents (project_id, id)` (у родителя — `UNIQUE (project_id, id)`). Проверка ключа и каскады идут мимо RLS: ключ только по `parent_id` позволил бы области A каскадом менять и удалять строки B, а вставке B — узнавать, есть ли строка A.
- **Представление над таблицей области — `WITH (security_invoker = true)`**, иначе политики применяются к его владельцу. **Материализованных представлений над данными области нет:** у них нет RLS, и `REFRESH` в работе области сохраняет её строки для всех.

**drizzle-kit:** `pgTable('documents', {...}, () => scopePgPolicies(projectScope)).enableRLS()` — drizzle-kit сгенерирует политики и `ENABLE ROW LEVEL SECURITY`, но **не FORCE и не отзыв TRUNCATE**: допишите `ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;` и `REVOKE TRUNCATE ON "documents" FROM PUBLIC, CURRENT_USER;` в ту же миграцию. Пропуск FORCE ловят гейт и `assertScopeReady`, право TRUNCATE — `assertScopeReady`.

<!-- example: examples/drizzle-schema.ts -->
```ts
import { defineProjectScope, SCOPE_COLUMN_TYPE } from '@hoshinotatsuya/project-scope';
import { scopePgPolicies } from '@hoshinotatsuya/project-scope/drizzle';
import { pgTable, text, uuid } from 'drizzle-orm/pg-core';

export const tenantScope = defineProjectScope({
  setting: 'app.tenant_id',
  column: 'tenant_id',
  columnType: SCOPE_COLUMN_TYPE.uuid,
  tables: ['invoices'],
});

// drizzle-kit generates the policies and ENABLE ROW LEVEL SECURITY, but NOT `FORCE ROW LEVEL SECURITY`
// and NOT `REVOKE TRUNCATE`: add both to the same migration by hand
//   ALTER TABLE "invoices" FORCE ROW LEVEL SECURITY;
//   REVOKE TRUNCATE ON "invoices" FROM PUBLIC, CURRENT_USER;
// (the coverage gate and assertScopeReady catch a missing FORCE, assertScopeReady a TRUNCATE privilege).
export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    number: text('number').notNull(),
  },
  () => scopePgPolicies(tenantScope),
).enableRLS();
```

**Работа с данными:**

Чтение и запись — `listDocuments` в примере выше: `withScope(db, projectScope, projectId, (tx) => …)`; принадлежность проекта пользователю — проверить ДО этого вызова.


- значение уходит `set_config('app.project_id', id, true)` тем же запросом, что таймауты pg-runtime (`localSettings`) — на транзакцию, не на сессию: следующий владелец соединения пула (и сосед под PgBouncer/Odyssey в transaction mode) контекста не видит;
- значение проверяется по типу колонки до запроса: пустое, не uuid, вне диапазона `integer`/`bigint`, управляющие и невидимые символы (NUL, пробел нулевой ширины, BOM, заполнители вроде U+3164), одиночный суррогат UTF-16 (Node отправил бы его как U+FFFD, и `'a\ud800b'` с `'a\udc00b'` стали бы одной областью), пробел по краям, запись не в NFKC (разложенные, полноширинные символы) — отказ; типы тоже: значение — `ScopeId<тип колонки>`, для uuid, text и varchar — только строка (число отвергает компилятор); целое приводится к одной записи (`-0` → `0`), uuid — к нижнему регистру. Само значение в текст отказа не попадает (он уходит в логи);
- к концу работы, до COMMIT, контекст обязан остаться тем же, а причины сквозного доступа — не быть: работа (или вложенная работа), сменившая `app.project_id` или задавшая причину, получает `ScopeConflictError`, и транзакция откатывается вместе со своими `SET`. Затем, до COMMIT, сессионные значения обоих параметров сбрасывает pg-runtime (`resetAppSettings`, нужен ≥ 0.7.1) к значению по умолчанию сессии — тому, что видит свежая сессия: `set_config(…, false)` или `SET` из работы не достаётся следующему владельцу соединения. Сброс идёт и под `transactionPooler`: его шлёт сам pg-runtime, а та же форма из работы — по-прежнему `PoolerIncompatibleError`. Это единственное, что снимает значение, оставленное работой в обход фильтра (`EXECUTE` в DO, функция): своих параметров сверка pg-runtime не видит. Свои имена в `resetAppSettings` вызывающий передаёт как есть — пакет добавляет к ним параметры области. Запрос, отложенный работой (`setImmediate`, незаждённый промис), после её возврата — `TransactionClientMisuseError`, как у pg-runtime после конца работы: иначе он попал бы в транзакцию между проверкой и COMMIT. Без пулера после транзакции соединение чистится целиком (`resetSession`; `resetSession` — только `true`, `false` отвергают типы и рантайм; что это значит для параметров соединения — «Чего это НЕ делает»);
- отложенные ограничения и триггеры ограничений выполняются в конце работы (`SET CONSTRAINTS ALL IMMEDIATE`, тем же сообщением, что сверка контекста), под контекстом области: на COMMIT контекста уже нет, и триггер увидел бы ноль строк. Их ошибка приходит до COMMIT, и `statementTimeoutMs` на них действует;
- вложенный вызов, начатый после того, как работа вернулась (забытый `await`), — отказ `TransactionClientMisuseError` из pg-runtime;
- вложенный `withScope` той же области на том же пуле — точка сохранения во внешней транзакции; на другом пуле — своя транзакция на своём соединении; другое значение (на любом пуле), другая область на том же пуле, сквозной доступ — `ScopeConflictError`. Вложенные вызовы, запущенные одновременно (`Promise.all`), безопасны только с pg-runtime 0.14.1 и новее: он выполняет их по очереди. С более ранними версиями откат одного стирал запись соседа, о которой тот уже сообщил «готово»;
- остальные опции — опции `transactionKeepingFailure` (`statementTimeoutMs`, `retry`, `transactionPooler`, …), кроме `nested`. `localSettings` — обычный объект; в нём нельзя параметры области и причины (в любом регистре: Postgres имена параметров регистр не различает) и смену роли транзакции (`role`, `session_authorization`).
- режим пулера без пробы сессии: `{ transactionPooler: true, sessionStateCheck: false }` оставляет текстовый фильтр pg-runtime (сессионный `SET` или `set_config(…, false)` в работе отклоняется до отправки) и сброс параметров области перед COMMIT, а убирает пробу сессии, которую pg-runtime шлёт вместе с BEGIN и COMMIT, — большую часть цены режима пулера ([Цена](#цена)). Что теряется: о встроенном состоянии сессии, изменённом в обход текстового фильтра (`SET search_path` или `SET ROLE` через `EXECUTE` в блоке `DO` или в функции), больше никто не сообщает ([`isolation.db.spec.ts`](src/context/isolation.db.spec.ts), «transactionPooler with sessionStateCheck: false …»).
- ошибки pg-runtime проходят как есть, среди них `PoolerIncompatibleError` (оператор работы, который оставил бы состояние сессии за пулером, — отказ до отправки) и `SessionStateLeakError`. Отказ оператора, отправленного через `client`, приходит самим собой. Отказ оператора через `tx` приходит самим собой с pg-runtime 0.11.0 и новее (обёртка drizzle `DrizzleQueryError` с текстом оператора в `query` — в поле ошибки `queryError`); с pg-runtime до 0.10 включительно — как `cause` обёртки drizzle `DrizzleQueryError`. Обход цепочки `cause`, начатый с самой ошибки, работает с любой версией ([`isolation.db.spec.ts`](src/context/isolation.db.spec.ts), «… a session SET sent through tx …»).

**Старт приложения:**

<!-- example: examples/startup.ts -->
```ts
import { assertScopeReady, type ScopeReadyOptions } from '@hoshinotatsuya/project-scope';
import type { Pool } from 'pg';
import { projectScope } from './scope';

// `pool` is the pool whose role the application works under (`db.$client`). A replica in recovery cannot
// build the policy reference itself: build it on the primary of the same database.
export const startup = async (pool: Pool, replicaPool: Pool, primaryPool: Pool): Promise<void> => {
  await assertScopeReady(pool, projectScope);
  const replicaOptions: ScopeReadyOptions = { canonicalFrom: primaryPool, timeoutMs: 10_000 };
  await assertScopeReady(replicaPool, projectScope, replicaOptions);
};
```

Проверка судит не список, а **каталог**: один проход находит всё, что касается данных области, — таблицы списка, их секции и наследников (все уровни `pg_inherits`), их ПРЕДКОВ по наследованию, любую таблицу или представление с колонкой области в любой схеме (созданные мимо списка, в том числе `DO $$ … EXECUTE`), представления и материализованные представления над всем этим (рекурсивно через `pg_depend`, даже без колонки области), внешние ключи на защищённые таблицы, правила. Роли — обе: `current_user` и `session_user` (вход под одной ролью с `ALTER ROLE вход SET role = приложение`: `SET ROLE NONE` возвращает к роли входа). Отношение вне защиты не судится, только если ДОКАЗАНО, что оно недоступно: ни у одной роли, чьими правами сессия может воспользоваться (от `current_user` и `session_user`: наследование или `SET ROLE` — то есть и при NOINHERIT; с Postgres 16 членство `WITH INHERIT FALSE, SET FALSE` не даёт ни того, ни другого и не считается, а членство с ADMIN OPTION считается — им роль выдаёт себе `SET`), нет ни одного права на строки — чтения или записи — ни на таблицу, ни на её колонки (`GRANT SELECT (колонка)`). REFERENCES и TRIGGER строк не отдают и доступом не считаются (см. «Чего это НЕ делает»). Право TRUNCATE, политики «на роль» и членства в ролях с особыми атрибутами считаются по тем же ролям. Кроме отношений, судятся пути мимо таблиц: функции с правами владельца, параметр области в определении функции, LEAKPROOF вне `pg_catalog`, сопоставления пользователей внешних серверов. Представление без `security_invoker`, владелец которого — сама роль сессии, допустимо: оно проходит её же политики под FORCE.

Отказ — `ScopeNotReadyError` с полным перечнем причин (`problems: { code, table, detail }[]`, коды — `SCOPE_PROBLEM`):

| Код | Что не так |
|---|---|
| `superuser`, `bypass-rls` | текущая роль или роль входа обходит RLS целиком, либо его обходит роль сквозного доступа (её политика тогда ничего не значит) |
| `escalation` | роль с REPLICATION (слот логического декодирования отдаёт строки всех областей); роль с CREATEROLE на Postgres ниже 16 (выдаёт себе членство в любой роли без суперправ; с 16 — только в созданные ею); роль входит в роль с суперправами, BYPASSRLS, REPLICATION, CREATEROLE (ниже 16), во встроенную `pg_execute_server_program`, `pg_read_server_files`, `pg_write_server_files`; роль может исполнять функции чтения файлов сервера (`pg_read_file`, `pg_read_binary_file`, `pg_stat_file`, `pg_ls_dir`, `lo_import`, `lo_export`); роль читает `pg_statistic` (там значения колонок всех областей; это право даёт `pg_read_all_data`) |
| `maintenance-role`, `member-of-maintenance-role` | пул открыт под ролью сквозного доступа или роль приложения в неё входит |
| `context-outside-transaction` | параметр области задан вне транзакции: сессионный `SET`, `ALTER ROLE/DATABASE … SET` — запрос «без контекста» видел бы область; причина сквозного доступа задана так же — каждая работа `withScope` падала бы `ScopeConflictError` |
| `table-missing`, `column-mismatch` | нет таблицы (или это не таблица — внешняя таблица RLS не поддерживает); нет колонки или тип не тот (сравнивается тип без длины: `varchar(64)` — `varchar`; домен — не тот тип) |
| `nondeterministic-collation` | колонка области с недетерминированной колацией: `acme` и `ACME` — одна область для сравнения |
| `rls-disabled`, `rls-not-forced`, `owner-without-force` | RLS выключен; нет FORCE (для владельца — изоляции нет прямо сейчас) |
| `policy-missing`, `policy-mismatch` | нет политики области или политики сквозного доступа; она (или политика сквозного доступа) не та: выражение отличается от эталона, не ALL, RESTRICTIVE, не на те роли |
| `foreign-policy` | на роль действует другая разрешающая политика |
| `truncate-privilege` | у роли сессии есть TRUNCATE на таблицу области |
| `unlisted-table` | таблица с колонкой области не в списке и не секция/наследник таблицы списка |
| `materialized-view` | материализованное представление над данными области |
| `view-not-invoker` | представление над данными области без `security_invoker = true`, владелец — не роль сессии |
| `inheritance-ancestor` | доступный предок по наследованию без колонки области |
| `foreign-key-across-scopes` | внешний ключ на таблицу области без пары колонок области; каскад (`CASCADE`, `SET NULL`, `SET DEFAULT`) в таблицу области из общей таблицы, которую роль сессии может менять, в том числе по цепочке ключей; `SET NULL` или `SET DEFAULT`, уводящий строку из её области |
| `rewrite-rule` | правило (`CREATE RULE`) на данных области — его действие исполняется правами владельца таблицы правила |
| `security-definer` | функция или процедура `SECURITY DEFINER` вне `pg_catalog`, до которой сессия дотягивается (EXECUTE, триггер на отношении, которое она меняет, событийный триггер), и её код идёт мимо политик: владелец их обходит (суперпользователь, BYPASSRLS, член такой роли, роль сквозного доступа или член её), строки таблицы области открывает ему отдельная разрешающая политика, или код читает незащищённые данные области, доступные только владельцу (материализованное представление). Судится и то, что вызывается дальше: функции и триггеры, до которых доходит эта функция |
| `routine-sets-scope` | функция, до которой сессия дотягивается, задаёт параметр области или причины в своём определении (`CREATE FUNCTION … SET app.project_id = …`): внутри неё другая область, а сверка контекста к концу работы этого не видит |
| `leakproof-function` | функция LEAKPROOF вне `pg_catalog`, которую сессия может вызвать: её условие вычисляется ДО политик, на строках всех областей, и notice или ошибка выносят значения |
| `user-mapping` | сопоставление пользователя внешнего сервера для роли сессии или PUBLIC: внешняя таблица этого сервера читает данные под ролью сопоставления (в том числе таблицы области этой же базы); куда смотрит сервер, проверка не судит |
| `trigger-in-cascade` | действие внешнего ключа (`CASCADE`, `SET NULL`, `SET DEFAULT`) запускает строчный триггер `BEFORE`, чей код называет данные области или не читается: внутри него FORCE выключен |
| `undetermined` | проверку не удалось выполнить или она не уложилась в `timeoutMs` — это отказ, а не «готово» |

Секция, к которой ни одна роль сессии не может обратиться напрямую, не судится: до её строк доходят через родителя, под
его политикой. Если таблицами владеет роль приложения, тот, кто создаёт секции по расписанию (pg_partman, задача cron),
должен выполнить и `scopePolicySql(scope, { tables: [секция] })`, иначе следующий старт — отказ.

За пулером в transaction mode проверка через пул работает, но параметры сессии читает у того серверного соединения,
которое ей досталось, а не у всех, что держит пулер. Параметр, оставленный случайным `SET` на другом, она не увидит.

Эталон выражений политик берётся у самого сервера: те же политики создаются на временной таблице в откатываемой транзакции `READ WRITE` и печатаются `pg_get_expr` — роли нужно право `TEMP` на базу (по умолчанию оно у PUBLIC). Пул с `default_transaction_read_only = on` проверку проходит; реплика в восстановлении не пишет вовсе — для неё эталон строится на основном: `canonicalFrom`. `canonicalFrom` — тот же пул — то же соединение (пул из одного соединения не ждёт сам себя). Потолок всей проверки — `timeoutMs` (по умолчанию 30 000, не больше 2^31−1: таймер Node дольше срабатывает сразу): занятый пул или блокировка каталога дают `undetermined`, соединение проверки уничтожается, а не возвращается в пул посреди запроса.

**Проверка без drizzle: `checkScopeCatalog(session, scope, { timeoutMs?, referenceSession?, signal? })`** (вход
`@hoshinotatsuya/project-scope/check`, не загружает ни одного пакета). Та же проверка, что `assertScopeReady`
(реализация одна; `assertScopeReady` — её вход через пул, и спека сверяет, что оба отвечают одним и тем же списком
на одних и тех же базах), на **одной сессии любого драйвера** — объекте с `query(text, values) → Promise<{ rows }>`.
Находки возвращаются (`problems`, `checkedAs`, `serverVersionNum`, `sessionUnusable`), а не бросаются; бросает она
только на неверных аргументах.

<!-- example: examples/check-any-driver.ts -->
```ts
import { readFileSync } from 'node:fs';
import { checkScopeCatalog, EXIT_CODE, readScopeConfig } from '@hoshinotatsuya/project-scope/check';
import { Client } from 'pg';

// The check from your own code, whatever ORM writes the queries: ONE connection as the application role, in
// autocommit. A node-postgres Client fits as is; another driver needs query(text, values) → { rows }.
export const checkIsolation = async (url: string): Promise<number> => {
  const scope = readScopeConfig(readFileSync('scope.json', 'utf8'));
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const report = await checkScopeCatalog(client, scope, { timeoutMs: 30_000 });
    for (const problem of report.problems) {
      console.error(`[${problem.code}] ${problem.table ?? '(session)'}: ${problem.detail}`);
    }
    if (report.problems.length === 0) {
      return EXIT_CODE.ok;
    }
    const onlyUndetermined = report.problems.every((problem) => problem.code === 'undetermined');
    return onlyUndetermined ? EXIT_CODE.undetermined : EXIT_CODE.findings;
  } finally {
    await client.end();
  }
};
```

- **Сессия** — один бэкенд, без открытой транзакции, под ролью приложения. Проверка не верит, а сверяет: pid
  бэкенда в начале и в конце и `now()` в двух операторах подряд (совпадает только внутри одной транзакции). Пул,
  раскидывающий вызовы по разным соединениям, и сессия внутри транзакции вызывающего — `undetermined`; во втором
  случае проверка больше ничего не отправляет и транзакцию вызывающего не откатывает. Одно клиентское соединение через
  пулер в transaction mode переходит между бэкендами: передайте `singleConnection: true`, и pid не сравниваются.
- **Независимость от драйвера**: значения — только текст или null (массивы — текстовым литералом с приведением в
  SQL), каждый запрос фактов возвращает одну текстовую колонку JSON. Спека прогоняет проверку клиентом
  node-postgres, у которого разбор типов возвращает сырой текст для КАЖДОГО типа, и получает тот же ответ.
- **Адаптеры** (по строке; проверен только node-postgres): postgres.js
  `const s = await sql.reserve(); const session = { query: (t, v) => s.unsafe(t, [...v]).then((rows) => ({ rows })) }`
  (потом `s.release()`); Kysely `db.connection().execute((c) => checkScopeCatalog({ query: (t, v) =>
  c.executeQuery(CompiledQuery.raw(t, [...v])) }, scope))`. У Prisma нет API, закрепляющего одно соединение вне
  её транзакции: для неё — CLI.
- `timeoutMs` (по умолчанию 30 000) и `signal` останавливают проверку: следующий запрос не уходит, ответ —
  `undetermined` и `sessionUnusable: true` (сессию закрыть: на ней ещё может идти запрос). `referenceSession` —
  сессия на основном сервере для горячей реплики. `readScopeConfig(text)` читает `scope.json` (отказ —
  `ScopeConfigError`), `scopeConfig(scope)` пишет его; `SCOPE_PROBLEM_TEXT` — строка на каждый код находки;
  `EXIT_CODE` — таблица кодов CLI.

**Сквозной доступ** — для очистки, миграций данных, отчётов по всем проектам:

```sql
CREATE ROLE app_maintenance LOGIN PASSWORD '…' NOSUPERUSER NOBYPASSRLS; -- отдельный вход
GRANT SELECT, INSERT, UPDATE, DELETE ON documents TO app_maintenance;
```

Работа сквозного доступа — `purgeOldDocuments` в примере выше: `withCrossScope(maintenanceDb, projectScope, { reason }, (tx) => …)`.


Не флаг в запросе: политику «все строки» получает только роль `maintenanceRole`, и база обязана быть открыта под ней — под ролью приложения отказ `CrossScopeRefusedError` ДО работы (иначе задача «отработала» бы на пустом множестве). Политика роли действует только без контекста области: та же роль в `withScope` видит одну область. Причина (10–1000 символов, без NUL и одиночных суррогатов UTF-16) уходит в параметр транзакции `scope.reasonSetting` (`app.project_id_cross_reason`) — триггер аудита читает её `current_setting(…, true)` и сверяет `current_user`. Работа сквозного доступа, задавшая контекст области или подменившая причину, — `ScopeConflictError` и откат. Роль приложения не должна входить в роль сквозного доступа (`assertScopeReady`: `member-of-maintenance-role`).

**Гейт покрытия.** Вход `/gate` — функции без раннера тестов (сервис, CLI, vitest); вход `/gate/jest` — готовая спека jest:

<!-- example: examples/scope-coverage.spec.ts -->
```ts
// A jest spec in your project: the schema and every migration keep the scope covered.
import { join } from 'node:path';

import { MIGRATION_LAYOUT } from '@hoshinotatsuya/project-scope/gate';
import { scopeCoverageGate } from '@hoshinotatsuya/project-scope/gate/jest';

import * as schema from './drizzle-schema';
import { tenantScope } from './drizzle-schema';

scopeCoverageGate({
  scope: tenantScope,
  schema, // drizzle tables (the module's exports)
  migrations: join(__dirname, '../drizzle'), // the migrations directory
  migrationLayout: MIGRATION_LAYOUT.drizzle, // drizzle | flyway | golang-migrate | dbmate
  minSchemaTables: 1, // the selection must not degenerate: "0 violations" over 0 tables means nothing
  casing: 'snake_case', // drizzle-orm 0.45: the database casing of drizzle({ client, casing }); not on 1.0
});
```

- выборка не выродилась: таблиц меньше `minSchemaTables` или миграций меньше `minMigrations` (по умолчанию по 1) — нарушение самой `evaluateScopeCoverage`; гейт jest требует ещё и таблиц с колонкой области с обеих сторон (иначе «нарушений ноль» ничего не значит);
- **схема:** каждая таблица drizzle с колонкой области — в списке области, каждая таблица списка — в схеме с этой колонкой. Имя колонки — то, что уходит в SQL: с `casing` базы drizzle (`drizzle(pool, { casing })`) поле `projectId: uuid()` — это `project_id`. Поле без явного имени, которое колонкой области становится только при `casing`, без переданного `casing` — нарушение. Материализованное представление над данными области и представление над ними без `.with({ securityInvoker: true })` — нарушения, кроме записанных в `notScoped` с причиной (`.existing()` представление — объект вне миграций drizzle, его судит `assertScopeReady`). «Над данными области» — колонка области в выборке ИЛИ запрос представления читает таблицу области: `count(*) FROM items` колонки не выводит, а сводит строки всех областей. Запрос читается по объектам drizzle (таблица, подзапрос, другое представление схемы) и по тексту `sql\`…\`` (имена таблиц области и представлений схемы). Причина `notScoped` короче порога и ненужная запись — нарушения и при прямом вызове `schemaScopeViolations`; в покрытии запись «лишняя», только если не понадобилась ни схеме, ни миграциям, а короткая причина — одна строка;
- **состав и порядок миграций каталога — как у самого инструмента** (`migrationLayout`, `MIGRATION_LAYOUT`). Правила сверены с настоящими инструментами: фикстуры `src/testing/layout-oracle` применены golang-migrate 4.18.3, dbmate 2.38.1 и Flyway OSS 11.20.3 к Postgres (`scripts/layout-oracle.sh`), их ответы записаны в `answers.json`, и спека требует от гейта тех же путей в том же порядке:
  - `drizzle` — по `meta/_journal.json`; `when` записей обязан строго расти (мигратор drizzle-orm на существующей базе применяет только `when` больше последнего применённого — запись с меньшим пропускается молча, проверено настоящим мигратором); файл вне журнала — отказ; без журнала (drizzle-kit 1.0) — каталоги `<время>_имя/migration.sql` в порядке drizzle-orm 1.0 (`localeCompare` имён каталогов);
  - `flyway` — всё дерево каталога; `V<версия>__` (префикс с учётом регистра, суффикс `.sql` в любом) по версии числами (`V2` раньше `V10`, `1.0` = `1` = `01` — повтор версии отказ, как у Flyway); `R__` — последними, по описанию (`_` → пробел, порядок строк Java); `U…` (откат) не применяется;
  - `golang-migrate` — только верхний уровень (подкаталоги не читает); `<номер>_<имя>.up.<любое расширение>` (`2_x.up.SQL`, `3_x.up.psql`, `4_x.up.sql.bak` — тоже миграции) по номеру; `1_` и `0001_` — одна версия, отказ;
  - `dbmate` — только верхний уровень; `<цифры>….sql` в порядке ИМЁН ФАЙЛОВ строкой (`10_` раньше `2_`), секция `-- migrate:up` (маркер с начала строки; без него или с операторами до него dbmate файл не применяет — отказ); одинаковые цифры — отказ.
  Раскладка не угадывается: есть журнал drizzle — она, иначе без `migrationLayout` — отказ, а не сортировка имён. Файл, похожий на миграцию (`.sql` в любом регистре или имя по шаблону раскладки), которого инструмент не применит, — отказ (гейт строже инструмента: колбэк Flyway `afterMigrate.sql`, `v2__…`, файл в подкаталоге у golang-migrate и dbmate); символическая ссылка на каталог — отказ. Другая раскладка — готовый список `MigrationFile[]` в порядке применения;
- **миграции**: миграция, в которой таблица получила колонку области (CREATE TABLE, ADD COLUMN, RENAME COLUMN, секция или наследник таблицы области), включает к своему концу ENABLE, FORCE и политику области; защита, бывшая полной, не снимается позже (DISABLE, NO FORCE, DROP POLICY без нового CREATE POLICY, ALTER POLICY, SET SCHEMA, переименование); политика области — ровно та, что строит пакет, в том числе в записи, в которой её печатает сервер (pg_dump, `drizzle-kit pull`); судится та, что осталась к концу истории: применённую миграцию не поправить, поэтому заменённая позже политика — не нарушение (предложения политики разбираются по тексту с литералами: эталон, спрятанный в литерал, не засчитывается); `ALTER POLICY … TO … USING … WITH CHECK`, `ALTER POLICY … RENAME TO …` и `DROP POLICY … CASCADE` (так их пишет drizzle-kit — проверено на выводе drizzle-kit 0.31.10, `src/testing/drizzle-kit-fixture`) меняют форму политики, и судится то, что получилось; к концу истории каждая таблица списка защищена, а таблиц с колонкой вне списка нет;
- **к концу истории** наследник таблицы области не наследует таблицу без колонки области; на таблице области нет чужой разрешающей политики и политики сквозного доступа не той формы; нет материализованного представления и представления без `security_invoker` над данными области; нет внешней таблицы с колонкой области (RLS у неё не бывает), нет правила на них; внешний ключ на таблицу области — парой колонок области (без списка колонок родителя — по его первичному ключу из миграций). Всё это можно исправить поздней миграцией (DROP и CREATE заново);
- **сразу нарушение:** параметр области, сохранённый в роли, базе или функции (`ALTER ROLE … SET app.project_id`), функция `LEAKPROOF`, членство в роли сквозного доступа, встроенной роли доступа к файлам сервера или `pg_read_all_data` (`GRANT`, `CREATE ROLE … IN ROLE`, `CREATE ROLE <она> ROLE/ADMIN/USER …`, `ALTER GROUP <она> ADD USER`), `BYPASSRLS`/`SUPERUSER`/`REPLICATION`/`CREATEROLE` роли (CREATEROLE — эскалация ниже Postgres 16, а версию сервера гейт не знает), `GRANT EXECUTE` на функции чтения файлов сервера (`pg_read_binary_file`, `lo_import`… или `ALL FUNCTIONS IN SCHEMA pg_catalog`), `ALTER … SECURITY DEFINER` функции, созданной не в этих миграциях (тела не видно), `DROP OWNED`, `ALTER FUNCTION … OWNER TO` функции, созданной не в этих миграциях (исполняется ли она правами владельца над данными области, не определить) или функции `SECURITY DEFINER`, касающейся области, `search_path` без `public` первым (`SET`, `set_config`, `ALTER ROLE/DATABASE … SET`: имена без схемы сервер разрешает не туда, куда их читает гейт) и то, что разбор заведомо прочёл бы не так, как сервер: элементы `CREATE SCHEMA … CREATE TABLE`, `ROLLBACK`, `standard_conforming_strings = off`, `UESCAPE`;
- **судится история целиком:** представление, правило или функция могут быть старше колонки области своей таблицы; секции и наследники получают колонку от родителя; перегрузки функции — разные функции; то, что удалено (в том числе вместе со столбцом, таблицей или схемой), не судится;
- **к концу истории** функция `SECURITY DEFINER`, которая касается данных области сама или через ДРУГИЕ функции миграций (в любом порядке создания: имя функции в тексте — вызов), или чьё тело не прочесть (динамический `EXECUTE`, язык кроме `sql` и `plpgsql`), — нарушение: «не определить» — отказ; `EXPLAIN ANALYZE` исполняет оператор, и `CREATE TABLE … AS` или `CREATE MATERIALIZED VIEW` под ним судятся как без него (просто `EXPLAIN` — нет);
- **непрочитанное — нарушение:** оператор, который создаёт, меняет или удаляет таблицу, представление, политику, правило, функцию или схему в незнакомой гейту записи; подстановка `${…}` вне строки (передайте текст с подставленными значениями); команда psql (`\set`); маркер `--> statement-breakpoint` внутри строки или тела;
- комментарии вырезаются (закомментированный FORCE не считается), литералы и тела `$$…$$` не читаются как SQL; юникодные имена `U&"proj\0065ct_id"` раскрываются так же, как на сервере; `CREATE TABLE IF NOT EXISTS` существующей таблицы её состояние не сбрасывает;
- `CREATE TABLE … AS`/`LIKE`/`OF тип` и `SELECT … INTO` разбор не понимает: такая таблица либо в списке области (тогда защита обязательна), либо в `notScoped` с причиной — иначе нарушение; `notScoped` принимает и представление, материализованное представление или внешнюю таблицу над данными области (например, читаемые только ролью сквозного доступа), и функцию `SECURITY DEFINER` — по имени без аргументов (её владелец проходит политики, или её динамический SQL данных области не касается). Таблицу с колонкой области вне списка `notScoped` не принимает, как и проверка при старте: таблице, которую читают до того, как область известна (членство пользователя в проектах), нужны другое имя колонки (`member_of`) и свои правила доступа;
- `adoptedLater: { таблица: причина }` — таблицы, созданные до пакета: защита в поздней миграции (см. «Перевод существующих таблиц»). Лишняя запись — нарушение.
- изменение данных таблицы области под FORCE (`UPDATE`, `DELETE`, `MERGE` по ней) и оператор, который сохраняет прочитанное из неё, напрямую или через представление (изменение другой таблицы, `CREATE TABLE … AS`, `SELECT … INTO`, `CREATE` и `REFRESH MATERIALIZED VIEW`, `COPY … TO`, `setval`), в миграции — нарушение без записи `dataMigrations: { имя файла миграции: причина }`: выполненный владельцем таблицы или любой ролью, подчинённой политикам, без контекста области такой оператор затрагивает или читает **ноль строк и не выдаёт ошибки**. Изменение другой таблицы от этого не безобидно: в `DELETE FROM files WHERE id NOT IN (SELECT file_id FROM items)` список пуст, и удаляются все файлы. Причина говорит, как файл выполняется на самом деле (под ролью с `BYPASSRLS` или с контекстом каждой области). `INSERT`, который только пишет в таблицу области, не отмечается: без контекста он громко отклоняется (`42501`). Лишняя запись — нарушение. Длина причины допущений (`adoptedLater`, `notScoped`) и сквозного доступа — по ВИДИМЫМ знакам: пробелы нулевой ширины, BOM, заполнители (U+3164) и пробелы подряд её не набирают.
- внешний ключ, который сервер проверяет после FORCE на таблице, где могут быть строки, — нарушение без записи в `dataMigrations`: проверка не видит ни одной строки, и ключ отмечается проверенным, что бы в них ни лежало. Это `ADD CONSTRAINT`, `VALIDATE CONSTRAINT`, `ALTER CONSTRAINT … ENFORCED`, новая колонка со значением (`DEFAULT`, `serial`, `GENERATED ALWAYS AS (…)`), `ATTACH PARTITION`, `DETACH PARTITION` таблицы, на которую ссылаются, `ALTER COLUMN … TYPE … USING`, вычисляющий новые значения колонки ключа, и `SET EXPRESSION`. `VALIDATE` ограничения, объявления которого гейт не видел, — тоже нарушение;
  - не судится то, что ни одна строка нарушить не может: таблица или колонка без `NOT NULL`, добавленная и не заполненная в той же миграции; ключ, который одна миграция сняла и поставила снова с другим `ON DELETE` (так пишет drizzle-kit); ключ, добавленный в одном из этих случаев с `NOT VALID` и проверенный поздней миграцией; простое приведение типа в `USING`;
  - ключ между `NO FORCE` и `FORCE` сервер проверяет по-настоящему, такая миграция проходит;
  - ключ в обёртке `DO $$ BEGIN ALTER TABLE …; EXCEPTION WHEN duplicate_object THEN null; END $$`, как писали старые версии drizzle-kit, читается как обычный `ALTER TABLE`. В остальных блоках `DO` и в функциях, которые выполняет миграция, гейт смотрит только, какие строки они могут изменить;
  - гейт не заметит: приведение с потерей точности (`numeric` в `integer`); новую колонку, тип которой — домен со значением по умолчанию; колонку, которая у наследника (`INHERITS`) уже была, когда родитель получил одноимённую; колонку identity, объявленную вместе с ключом (`GENERATED … AS IDENTITY REFERENCES …`): такой ключ PostgreSQL не проверяет ни под какой ролью, поэтому добавляйте его отдельным оператором. Нарушения ищите [вручную](#внешние-ключи-на-уже-защищённых-таблицах).
- Тело `BEGIN ATOMIC … END` функции и процедуры — часть своего оператора (как у psql и сервера): `SECURITY DEFINER` с таблицей области во втором операторе тела — нарушение. Незакрытое тело — «SQL not parsed». Секция при `RENAME`/`SET SCHEMA` (своём или родителя) остаётся секцией; `DETACH PARTITION` делает её самостоятельной таблицей (с колонкой области — в список или `notScoped`); `DROP TABLE` секционированной таблицы уносит секции. Журнал drizzle с BOM или не JSON — отказ с причиной (drizzle-orm на таком журнале тоже отказывает).

#### Что знает только проверка при старте

Гейт читает текст миграций. Он ловит ошибку, а не умысел: SQL можно написать так, что проверка текста его пропустит, а
в теле `DO $$…$$` и в динамическом SQL не судится ничего, кроме внешнего ключа в обёртке drizzle-kit. Рубеж — проверка при старте: она читает каталог настоящей базы.
Гейт молчит о таком:

- права: `GRANT TRUNCATE` или `GRANT ALL` на таблицу области, `SELECT` на `pg_statistic`, кто владеет таблицами;
- каскад из общей таблицы в таблицу области и триггеры, которые запускает действие внешнего ключа: и то и другое зависит
  от прав и владельцев;
- сопоставления пользователей внешних серверов и событийные триггеры;
- всё, что изменено руками или инструментом мимо миграций, в том числе секции, созданные по расписанию.

## CLI: `project-scope check`

Проверка на старте как команда для CI, шагов деплоя и заданий Kubernetes — для любого стека, в базе которого есть
таблицы области: она читает каталог, а не ваш код. Запускайте после миграций, под ролью приложения.

<!-- help: check -->
```text
Usage: project-scope check [scope] [options]

Scope (one of):
  --config FILE              scope.json: {"version":1,"setting","column","columnType","tables",
                             "maintenanceRole"?}
  --setting NAME --column NAME --column-type TYPE --table NAME [--table NAME ...]
                             [--maintenance-role NAME]

Connection (from the environment only, never an argument):
  --url-env NAME             env var with the URL of the APPLICATION role (default: DATABASE_URL)
  --pg-env                   use PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE instead
  --reference-url-env NAME   a primary of the same database, when checking a hot standby
  --connect-timeout-ms N     connect deadline with retries (default: 60000)

Check and output:
  --timeout-ms N             ceiling of the check (default: 30000)
  --format text|json|sarif   result on stdout (default: text); --json is --format json
  --json-file PATH           also write the JSON report
  --sarif-file PATH          also write SARIF 2.1.0
  --source-root DIR          base of SARIF paths (default: current directory; the repository root in CI)
  --log-format text|json     diagnostics on stderr (default: text)
  --debug                    stack traces in errors
  --fail-on-warnings         a warning (the checked role owns a scope table) is a finding: exit 10

Exit codes: 0 ready, 10 not ready, 11 could not determine, 3 cannot connect,
            8 interrupted, 2 usage (also a missing pg package), 1 internal error
```

**Область** — файл `scope.json` (или флаги; не то и другое сразу и не половина флагов):

<!-- example: examples/ci/scope.json -->
```json
{
  "version": 1,
  "setting": "app.tenant_id",
  "column": "tenant_id",
  "columnType": "uuid",
  "tables": [
    "invoices",
    "payments"
  ],
  "maintenanceRole": "app_maintenance"
}
```

Отказ — код 2: `version` не 1, неизвестный ключ (опечатка `maintenaceRole` иначе молча выключила бы проверку роли
обслуживания), отсутствующий ключ, ключ, повторённый дважды (`JSON.parse` молча оставил бы последний `tables`, а
читающий ревью видел бы первый), пустой `tables`, файл в UTF-16 (PowerShell 5 `Out-File`); метку порядка байтов
UTF-8 файл может иметь. Таблицы из базы не угадываются: список, выведенный из каталога, согласен с любым каталогом.
Таблица с колонкой области вне списка — находка (`unlisted-table`). Проект на TypeScript держит одно описание одной
проверкой в своём наборе: `expect(readScopeConfig(readFileSync('scope.json', 'utf8'))).toEqual(scope)` — или пишет
файл из `scopeConfig(scope)`. `project-scope policies --config scope.json` печатает SQL миграции той же области
(`scopePolicySql`) без базы.

**Соединение — только из окружения**: аргумент виден в списке процессов и в логах CI.

- `DATABASE_URL` (или переменная, которую называет `--url-env NAME`), либо `--pg-env` — `PGHOST`, `PGPORT`,
  `PGUSER`, `PGPASSWORD`, `PGDATABASE`, как их читает node-postgres (`PGHOST` и `PGDATABASE` обязательны: иначе
  драйвер молча возьмёт localhost и пользователя ОС).
- Не задана и **пустая** — отказ (код 2): незаданный секрет GitHub раскрывается в пустую строку. Только URL
  `postgres://` и `postgresql://`, которые разбираются: без схемы node-postgres читает `user:password@host/db` как имя
  базы, в котором почти весь пароль. Зарезервированный символ пароля — в процентной записи (`encodeURIComponent`):
  URL с `@` после хоста тоже отказ — незакодированные `/`, `?` или `#` в пароле обрывают хост раньше времени
  (`postgres://app:5544/xy@db/app` разбирается как хост `app` и порт `5544`).
- Всё в командной строке, похожее на строку подключения (`://`, `user:password@`, `password=`), — отказ без эха.
- Рекомендуется URL **без** пароля в обычной переменной и пароль в `PGPASSWORD` из секрета. GitHub маскирует только
  точную строку секрета; раскодированную или перекодированную запись — нет. Kubernetes: `env` из `secretKeyRef`,
  не `args`. POSIX-оболочка хранит `VAR=… команда` в истории: `read -rs PGPASSWORD; export PGPASSWORD`. cmd.exe:
  присваивание целиком в кавычках, `set "DATABASE_URL=postgres://…"` (`&` без кавычек обрывает команду).
- Пароль не попадает ни в один вывод: весь текст — результат, диагностика, ошибки драйвера, стек `--debug`, файлы
  отчётов — проходит один фильтр, который убирает весь URL, пароль как записан, раскодированный, перекодированный и в
  JSON-экранировании (и часть после каждого `@` — для пароля с незакодированным `@`), значения
  `password`/`sslpassword` в строке запроса и `PGPASSWORD`; документы JSON и строки журнала в JSON очищаются до
  сериализации. Хост, порт, база и пользователь печатаются такими,
  какими их берёт драйвер: с учётом параметров URL и переменных `PG*`
  (они отвечают на вопрос «какую базу проверили», и сервер сам называет их в ошибках). Очень короткий пароль портит
  текст там, где совпал.
- Подключение повторяется до `--connect-timeout-ms` (сервис CI может ещё стартовать) только для временных причин:
  DNS, закрытый порт, нет ответа, сервер стартует, много соединений. Неверный или не заданный пароль, нет права
  `CONNECT`, отсутствующая база, ошибка TLS и нечитаемый файл сертификата — сразу отказ с причиной в `error.reason` (`auth`, `database-missing`, `tls`, `dns`, `refused`,
  `timeout`). node-postgres 8 читает `sslmode=require` как `verify-full`: сертификат должен проверяться
  (`sslrootcert`), или `uselibpqcompat=true&sslmode=require` для смысла libpq.

**Проверяется роль входа соединения.** Берите роль, под которой входит приложение. URL суперпользователя или роли
миграций — не «неверная, но проходящая» настройка: суперпользователь — находка `superuser`, роль с `BYPASSRLS` —
`bypass-rls`. Опции `--role` (`SET ROLE`) нет намеренно: проверка судит и `session_user` — вход, к которому сессия
вернётся через `SET ROLE NONE`. Горячая реплика эталон политики не построит (она не пишет): основной сервер той же
базы — в другой переменной, `--reference-url-env PRIMARY_URL`.

**Коды выхода** (`EXIT_CODE` входа `/check`; одна таблица для команд семейства):

<!-- exit-codes -->
| Код | `EXIT_CODE` | Значение |
|---|---|---|
| 0 | `ok` | готово: находок нет |
| 10 | `findings` | не готово: есть хотя бы одна находка, кроме `undetermined` (или предупреждение, с `--fail-on-warnings`) |
| 11 | `undetermined` | не удалось определить (нет права `TEMP`, запрос упал, потолок времени) — отказ, а не «готово» |
| 3 | `connect` | нет соединения за `--connect-timeout-ms`, или неверный пароль, нет базы, TLS |
| 8 | `interrupted` | SIGINT или SIGTERM: попытка подключения или проверка остановлена, соединение сброшено (второй сигнал — сразу) |
| 2 | `usage` | неверные флаги, область, окружение, Node ниже 24, нет пакета `pg` (для `check`), путь отчёта недоступен для записи или это каталог; база не трогалась |
| 1 | `internal` | ошибка самой команды; это же код Node при падении |
<!-- /exit-codes -->

1 — не «находки» (как у части линтеров): Node выходит с 1 на непойманном исключении, и гейт, чей код находок
совпадает с кодом падения, не отличит «нашёл проблемы» от «сломался». Читатель, закрывший канал раньше времени
(`| head -1`), код не меняет.

**Вывод.** Результат — в stdout: текст по умолчанию, `--format json` (тот же документ, что `--json-file`) или
`--format sarif` (как `--sarif-file`). Диагностика — в stderr (`--log-format json` для сборщиков логов). В JSON и
SARIF документ печатается на любом пути, включая неверный вызов, и ровно один. Файлы отчётов пишутся целиком или
никак (временный файл и переименование); путь, недоступный для записи, каталог или один и тот же путь у
`--json-file` и `--sarif-file` — код 2 до подключения. Если переименование в конце всё же не удалось (путь за это
время стал каталогом), stderr говорит, что файл не записан, а код выхода остаётся кодом вердикта. Без цвета и без зависимости от
терминала.

Отчёт JSON — `schemaVersion: 1`, его JSON Schema лежит в пакете (`@hoshinotatsuya/project-scope/schema/report.v1.json`).
Поля: `outcome` (`ready`, `not-ready`, `undetermined`, `connect-failed`, `usage-error`, `interrupted`,
`internal-error`), `exitCode`, `connection` (хост, порт, база, пользователь, источник; никогда не URL), `error`
(`code`, `reason`, `message`, `sqlState`, `detail`, `hint`, `attempts`), `scope`, `config`, `checkedAs`,
`serverVersionNum`, `problems` (`code`, `table`, `detail`), `warnings` (той же формы), `summary`. Незнакомые поля
потребитель пропускает, незнакомый `outcome` считает отказом.

**Предупреждения.** `session-owns-table`: проверяемая роль владеет таблицей области или состоит в роли-владельце. С
FORCE политики к ней применяются, поэтому это не находка; но одна команда этой роли (`ALTER TABLE … NO FORCE ROW LEVEL
SECURITY`, `DROP POLICY`) снимает защиту — и внедрённая команда тоже. Отдайте таблицы роли миграций (`ALTER TABLE …
OWNER TO migrator`). Предупреждение — строка в stdout, запись в `warnings` в JSON и результат SARIF с
`level: "warning"`; код выхода остаётся 0, если нет `--fail-on-warnings`.

**SARIF 2.1.0** (GitHub code scanning, GitLab через конвертер): каждый код находки — правило, перечислены всегда,
как и предупреждение `session-owns-table`;
идентификатор правила — сам код (`rls-not-forced`, …). У находки в каталоге нет строки исходника, поэтому её место —
строка `scope.json`, которой база не соответствует: запись таблицы в `tables`, строка `"tables"` для отношения вне
списка, строка `"setting"` для находок роли и сессии, строка `"maintenanceRole"` для кодов роли обслуживания; объект
базы (`public.payments`, `role:app`) — логическое место. Каждая находка — `kind: "fail"`, `level: "error"`, и
«не удалось определить» тоже (предупреждение — `level: "warning"`): для других видов SARIF допускает только `level: "none"`, а это читалось бы как
«чисто». Запуск, который не проверял (неверный вызов, нет соединения), — без результатов и с
`executionSuccessful: false` и причиной. `partialFingerprints` — хэш кода, таблицы и деталей (без хоста): одна и та же
находка на стенде и в CI — одно предупреждение. С флагами вместо `--config` у результатов только логическое место;
принимает ли такие GitHub code scanning, не проверено — для выгрузки берите `--config`.

<!-- example: examples/ci/github-actions-rls-check.yml -->
```yaml
# Check row-level security as the APPLICATION role and show the findings in GitHub code scanning.
# Copy into .github/workflows/. Any migration tool works: the check reads the database, not your code.
name: rls-check
on: [pull_request]
permissions:
  contents: read
  security-events: write # upload-sarif
jobs:
  rls:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:17
        env:
          POSTGRES_PASSWORD: ci-only
        ports: ['5432:5432']
        options: >-
          --health-cmd "pg_isready -U postgres" --health-interval 2s --health-timeout 2s --health-retries 30
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 24
      - name: Apply migrations (they create the application role "app" and its grants)
        run: npx --yes prisma migrate deploy # or drizzle-kit migrate, pg-migrate, flyway migrate, ...
        env:
          DATABASE_URL: postgres://postgres:ci-only@localhost:5432/postgres
      - name: Check isolation as the application role
        run: >-
          npx --yes @hoshinotatsuya/project-scope@0.8.0 check
          --config scope.json
          --json-file project-scope.json
          --sarif-file project-scope.sarif
        env:
          # A URL without the password, the password in PGPASSWORD: a URL printed by any tool leaks nothing.
          # A throwaway CI database may use a literal; a real one takes it from secrets.
          DATABASE_URL: postgres://app@localhost:5432/postgres
          PGPASSWORD: app-ci-only
      - uses: github/codeql-action/upload-sarif@v3
        if: always()
        with:
          sarif_file: project-scope.sarif
          category: project-scope
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: project-scope-report
          path: project-scope.json
```

**Без проекта на Node** (Python, Go, Prisma на другом рантайме): `npx --yes @hoshinotatsuya/project-scope@0.8.0`
нужен только Node 24 (`actions/setup-node`); ставятся пакет и `pg`, ничего от drizzle (матрица потребителей
запускает команду, рядом с которой стоит только `pg`; без `pg` команда `check` — код 2 с названием пакета, а
`policies` работает). В проекте на Node с установленным пакетом:
`npx --no-install project-scope check …`. Какую версию `pg` выберет npm под `npx`, и Yarn PnP не проверялись.
Оболочки Windows не проверялись: пути разбирает `path` Node, в выводе нет цвета и концы строк `\n`; Ctrl+C — это
SIGINT, `taskkill /F` завершает процесс без сигнала.

## Цена

Все четыре скрипта лежат в [`bench/`](bench); перезапустите их, прежде чем опираться на строку. Машина для всех
чисел ниже: Apple M4, macOS 27.0.1, Docker 29.9.3, PostgreSQL 15.20 (`postgres:15-alpine` в docker, который оказался
15.20; `PG_TEST_IMAGE=postgres:15.20-alpine` закрепляет его), Node.js 24.22.1, drizzle-orm 0.45.2, pg 8.18.0.
Машина была занята: каждый скрипт печатает load average до и после, а числа — диапазоны по трём прогонам или
раундам, а не один прогон.

**Одна транзакция** (2026-12-22, 0.7.0, pg-runtime 0.14.1). `withScope`
ходит до сервера чаще, чем транзакция, написанная вручную
([`bench/withscope-cost.cjs`](bench/withscope-cost.cjs), запуск через `scripts/with-postgres.sh`: один запрос
работы — `select` drizzle на 2 строки; одно соединение пула, без пулера между ними; круги до сервера одного прогона
посчитаны в `Client#query` пакета `pg`; время всей транзакции на стороне клиента, 2000 прогонов после 200
прогревочных, варианты чередуются; три прогона, load average в их начале — от 7 до 9):

| Транзакция | Кругов до сервера | Медиана, мс | p95, мс |
|---|---|---|---|
| вручную: `db.transaction` drizzle, сначала `set_config(…, true)` | 4: BEGIN, `set_config`, запрос, COMMIT | 0.92–2.13 | 2.30–4.78 |
| `withScope` | 7: ещё отложенные ограничения вместе с проверкой, что работа не сменила контекст (одно сообщение), сброс параметров области до COMMIT и сброс соединения после него (пачка команд за один круг) | 1.62–3.75 | 3.89–8.37 |
| `withScope`, `transactionPooler: true` | 6, в них 9 команд: сброса соединения нет (он попал бы на серверное соединение другого клиента), зато BEGIN и COMMIT едут вместе с пробой сессии pg-runtime, которая читает `pg_settings`, `pg_depend`, `pg_cursors`, `pg_prepared_statements`, `pg_listening_channels()` и `pg_locks` | 2.63–5.54 | 6.09–10.64 |

В каждом прогоне `withScope` шёл в 1,8 раза дольше ручной транзакции, режим пулера — в 2,6–3,0 раза: миллисекунды зависят от загрузки
машины, отношения почти нет. Режим пулера
делает на круг меньше режима по умолчанию и всё равно медленнее: его лишняя цена — работа пробы на сервере, а не
круги до него.

**За PgBouncer** (2026-12-08, 0.5.0, pg-runtime 0.12.0;
[`bench/withscope-pooler-throughput.cjs`](bench/withscope-pooler-throughput.cjs), запуск через
`PG_POOLER_POOL_SIZE=8 scripts/with-pgbouncer.sh`: PgBouncer 1.26.1 в режиме transaction с 8 серверными
соединениями, 16 и 64 клиента, по 5 с на вариант после 1 с прогрева, три раунда, порядок через раунд обратный;
load average в начале — 3,7, в конце — 9,7; зафиксированных транзакций в секунду, диапазон по раундам):

| Транзакция через PgBouncer | 16 клиентов | 64 клиента |
|---|---|---|
| вручную: `db.transaction` drizzle | 5238–5474 | 5140–5323 |
| `withScope`, `transactionPooler: true` | 1791–1908 | 1788–1922 |
| `withScope`, `transactionPooler: true, sessionStateCheck: false` | 3266–3335 | 3265–3331 |
| вручную на голом клиенте `pg` | 5334–5563 | 5084–5543 |
| то же с пробой сессии в BEGIN и COMMIT | 2460–2554 | 2308–2545 |

Режим пулера фиксирует примерно в 2,9 раза меньше транзакций в секунду, чем ручная транзакция (от 2,8 до 3,0 в
каждом раунде). Большая часть — проба: одна она опускает голую транзакцию примерно с 5400 до 2500 в секунду, а
`sessionStateCheck: false`, который убирает пробу и оставляет текстовый фильтр и сброс параметров области, даёт
примерно в 1,6 раза меньше, чем вручную. Ручные транзакции упираются примерно в 5300 в секунду и при 16, и при 64
клиентах, так что потолок здесь — стенд (один процесс Node.js, PgBouncer и Docker на занятом ноутбуке), а не
Postgres, и отношения — отношения этого стенда. Если ваша нагрузка через пулер близка к пределу базы, померьте,
прежде чем включать режим пулера. По сети каждый лишний круг добавляет ещё и свою задержку.

**Проба по частям** ([`bench/session-probe-parts.cjs`](bench/session-probe-parts.cjs): каждая колонка пробы
отдельным `SELECT`, 2000 вызовов циклом на сервере, без сети, семь раундов, под ролью приложения; 2026-12-08,
pg-runtime 0.12.0, 334 настройки сервера; медианный раунд, в скобках — самый быстрый и самый медленный):

| Часть пробы | На вызов, мс | Доля |
|---|---|---|
| вся проба | 0.403 (0.402–0.422) | 100% |
| `pg_settings` (настройки уровня сессии) | 0.251 (0.249–0.255) | 62% |
| `pg_locks` (advisory-блокировки этой сессии) | 0.048 (0.047–0.049) | 12% |
| `pg_depend` (временные объекты этой сессии) | 0.027 (0.026–0.027) | 7% |
| `pg_cursors` (курсоры WITH HOLD) | 0.016 (0.016–0.017) | 4% |
| `pg_prepared_statements` | 0.016 (0.016–0.018) | 4% |
| `pg_listening_channels()` | 0.006 (0.005–0.006) | 1% |
| `current_user`, `session_user` | 0.003 | 1% |
| `SELECT 1`, для масштаба | 0.001 | 0% |

`pg_settings` — представление над `pg_show_all_settings()`, которая на каждый вызов строит строку для каждой
настройки сервера; проба идёт дважды за транзакцию. Для `pg_locks` Postgres сам документирует цену: чтение
блокирует менеджер блокировок, и при очень частом обращении это может сказаться на производительности базы
([pg_locks](https://www.postgresql.org/docs/current/view-pg-locks.html)).

**Политика** (2026-12-08, 0.5.0; [`bench/policy-cost.cjs`](bench/policy-cost.cjs), запуск через
`scripts/with-postgres.sh`: две копии таблицы на 1 000 000 строк в 1000 областях с B-tree по колонке области, одна
без RLS, другая со `scopePolicySql`, обе после `VACUUM (ANALYZE)` до первого запроса, так что Index Only Scan не
читает страницы кучи; роль приложения без суперправ; каждый запрос 2000 раз выполняет цикл PL/pgSQL на сервере
через `EXECUTE … USING` (разбор, план и выполнение каждый раз, как у безымянного оператора из `pg`), каждый раз для
другой области, семь раундов, строки чередуются; медианный раунд каждого из трёх прогонов; load average от 3,7 до
4,2):

| Запрос | План | Строк | На запрос, цикл на сервере, мс | `EXPLAIN (ANALYZE, TIMING OFF)`, медиана, мс | `EXPLAIN (ANALYZE)`, медиана, мс |
|---|---|---|---|---|---|
| RLS выключен, `count(*)` с `WHERE область = $1` | Aggregate → Index Only Scan | 1 (из 1000) | 0.046 | 0.047–0.052 | 0.068–0.071 |
| политика, тот же `count(*)` с `WHERE область = $1` | Aggregate → Result → Index Only Scan | 1 | 0.054–0.056 | 0.053–0.056 | 0.105–0.111 |
| политика, `count(*)` без `WHERE` | Aggregate → Index Only Scan | 1 | 0.049–0.050 | 0.042–0.045 | 0.069–0.072 |
| RLS выключен, первая страница 50 строк с `WHERE` | Limit → Sort → Index Scan | 50 | 0.082–0.083 | 0.070–0.076 | 0.089–0.094 |
| политика, та же страница с `WHERE` | Limit → Sort → Result → Index Scan | 50 | 0.113–0.115 | 0.116–0.119 | 0.149–0.158 |
| политика, первая страница 50 строк без `WHERE` | Limit → Sort → Index Scan | 50 | 0.076–0.078 | 0.064–0.069 | 0.089–0.097 |
| политика, без контекста, `count(*)` | Aggregate → Index Only Scan (условие NULL) | 0 строк в счёте | 0.023–0.024 | 0.014–0.015 | 0.014–0.015 |

В каждую строку цикла входит его собственный поиск области и `set_config`, около 0,007 мс. Выражение политики
STABLE (`current_setting`) и становится условием индекса: запрос без `WHERE` идёт тем же индексным планом, что
запрос с фильтром без RLS, и он не медленнее. Рекомендуемый режим — фильтр остаётся, политика стоит за ним —
добавляет один узел Result: он один раз сверяет область с настройкой и потом пропускает через себя все строки
области. Это около 0,01 мс для подсчёта и около 0,03 мс для страницы из 50 строк, отсортированных из 1000.
`EXPLAIN (ANALYZE)` с таймингом по умолчанию дважды читает часы на каждую строку в каждом узле и показывает этот
лишний узел в два–четыре раза дороже, чем он есть: прежние версии этой таблицы, снятые так, давали для страницы
0,09 мс. Без индекса по колонке области каждый запрос проходил бы таблицу целиком — индекс по ней (или ведущей
колонкой составного) обязателен.

**Другие индексы под политикой.** Политика обязана отсеять строку раньше, чем её увидит ваше условие, если функция,
стоящая за условием, не помечена `LEAKPROOF`. У `=` и `<` на целых числах, `text`, `uuid`, `boolean`,
датах и времени пометка есть; у `=` и `<` на `numeric`, перечислениях, массивах и `jsonb`, у `LIKE`, `lower(email) = …`,
`@@` полнотекстового поиска и `@>` по `jsonb` — нет. Такое условие не становится условием индекса:
Postgres читает все строки области и отсеивает их, а для области, которой принадлежит большая часть таблицы, это полный
просмотр. Смотрите план таких запросов под ролью приложения и с заданным контекстом
([`policy-indexes.db.spec.ts`](src/policy/policy-indexes.db.spec.ts)).

## Перевод существующих таблиц

Порядок важен: политика без контекста отдаёт ноль строк, поэтому код должен научиться задавать контекст РАНЬШЕ, чем включится RLS.

1. Колонка области в каждой таблице списка: `ADD COLUMN project_id uuid` → заполнить (пачками) → `SET NOT NULL` (на больших таблицах — через `CHECK … NOT VALID` и `VALIDATE`) → индекс `CREATE INDEX CONCURRENTLY` по колонке области (или ведущей колонкой составного). Внешние ключи между таблицами области — перевести на пары колонок области сейчас, до FORCE: после него сервер [не сверяет их](#внешние-ключи-на-уже-защищённых-таблицах) с лежащими строками.
2. Код: весь доступ к таблицам области — в `withScope` (до включения RLS контекст ничего не меняет), обслуживающие задачи — `withCrossScope` под отдельной ролью. Роль сквозного доступа заводится и получает GRANT.
3. Миграция: `scopePolicySql(scope)` для этих таблиц. `ALTER TABLE … ENABLE/FORCE` и `CREATE POLICY` берут ACCESS EXCLUSIVE ненадолго — с `lock_timeout` и повтором, как любой DDL на горячей таблице. В гейте эти таблицы — в `adoptedLater` с причиной.
4. Старт: `assertScopeReady(pool, scope)` — после того, как миграция дошла до всех баз. До этого прогоните её в CI на копии схемы прода: она судит весь каталог и строга намеренно, так что функция расширения `SECURITY DEFINER`, чей владелец обходит RLS, или функция `LEAKPROOF` остановит старт, пока вы с ней не разберётесь.
5. Поздние миграции данных по этим таблицам (заполнение, `UPDATE`, `DELETE`) — под ролью с `BYPASSRLS` или по области с её контекстом: после FORCE владелец без контекста тихо меняет ноль строк. Такие файлы — в `dataMigrations` гейта.

### Внешние ключи на уже защищённых таблицах

`ADD CONSTRAINT … FOREIGN KEY`, выполненный владельцем таблицы после FORCE, не видит строк и отвечает успехом. Снимите FORCE с обеих таблиц на время проверки. Все команды должны идти одной транзакцией: если ваш мигратор уже выполняет файл в транзакции (так делает drizzle), уберите `BEGIN` и `COMMIT`, иначе его транзакция закончится на вашем `COMMIT`:

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE comments NO FORCE ROW LEVEL SECURITY;
ALTER TABLE documents NO FORCE ROW LEVEL SECURITY;
ALTER TABLE comments ADD CONSTRAINT comments_document_fk
  FOREIGN KEY (project_id, document_id) REFERENCES documents (project_id, id);
ALTER TABLE comments FORCE ROW LEVEL SECURITY;
ALTER TABLE documents FORCE ROW LEVEL SECURITY;
COMMIT;
```

Это должны быть отдельные операторы: в одном `ALTER TABLE` сервер проверяет строки после всех действий, уже с возвращённым FORCE. `NO FORCE` держит исключительную блокировку до COMMIT, поэтому без защиты таблицы не прочитает никто, но и читать их в это время нельзя вовсе. На большой таблице выполните один только ключ под ролью с `BYPASSRLS`, которая состоит в роли-владельце, и запишите файл в `dataMigrations`. У секционированной таблицы `NO FORCE` нужен секциям, а не только родителю.

Ключ, который добавили после FORCE раньше, отмечен проверенным, но может им не быть. Ищите нарушения под ролью, которая видит все строки (суперпользователь или `BYPASSRLS`); `VALIDATE CONSTRAINT` для уже отмеченного ключа не делает ничего:

```sql
SELECT c.* FROM comments c
WHERE c.document_id IS NOT NULL
  AND NOT EXISTS (SELECT FROM documents d WHERE (d.project_id, d.id) = (c.project_id, c.document_id));
```

Роль сквозного доступа позже: заведите роль, положите `scopePolicySql(scope, { policies: 'maintenance' })` в миграцию и только потом выкатывайте область с `maintenanceRole`: без политики проверка при старте отвечает `policy-missing`.

Откат: сначала выкатите версию без `assertScopeReady` (или такую, где его ошибка только пишется в лог): при выключенном RLS он отвергает старт, и ближайший перезапуск превратит откат в простой. Затем `ALTER TABLE … DISABLE ROW LEVEL SECURITY`; код с `withScope` продолжает работать. Миграцию с такой командой гейт отвергает, поэтому выполняйте её вручную.

## Требования: drizzle-orm 0.45 и 1.0

| | drizzle-orm 0.45 (`>=0.45.2 <0.46`) | drizzle-orm 1.0 (`>=1.0.0-rc.6 <2`) |
|---|---|---|
| `@hoshinotatsuya/pg-runtime` | 0.7.1 и новее | 0.10.0 и новее (первый выпуск с drizzle-orm 1.0 в диапазоне peer) |
| как построить базу | `drizzle({ client: pool })` (и `drizzle(pool)`) | только `drizzle({ client: pool })`: `drizzle(pool)` читает пул как объект настроек и строит новый пул с настройками по умолчанию, то есть `withScope` работал бы на пуле, который вы не настраивали (проверено в `@hoshinotatsuya/pg-runtime`) |
| колонка без явного имени (`tenantId: uuid()`) | имя даёт параметр базы `casing` (`drizzle({ client, casing })`); тот же `casing` передайте гейту ([`schema-scope-violations.drizzle-045.spec.ts`](src/gate/schema-scope-violations.drizzle-045.spec.ts)) | имя даёт определение таблицы (`snakeCase.table(...)`); гейт читает это имя, а параметр `casing` — отказ: в 1.0 у базы нет `casing` ([`schema-scope-violations.drizzle-1.spec.ts`](test-deps/drizzle-1/specs/schema-scope-violations.drizzle-1.spec.ts)) |
| миграции drizzle-kit для `readMigrationFiles` | `meta/_journal.json`: состав и порядок — из журнала; `when`, который не растёт, — отказ, потому что мигратор 0.45 такую запись пропускает ([`drizzle-journal.drizzle-045.db.spec.ts`](src/gate/drizzle-journal.drizzle-045.db.spec.ts)) | каталог на миграцию, `<время>_<имя>/migration.sql`, в порядке drizzle-orm 1.0 (`localeCompare` имён каталогов). На существующей базе мигратор 1.0 применяет каталог, влитый позже со СТАРШИМ именем, после более новых; гейт судит порядок имён, то есть порядок новой базы ([`drizzle-migrator.drizzle-1.db.spec.ts`](test-deps/drizzle-1/specs/drizzle-migrator.drizzle-1.db.spec.ts), [`read-migration-files.drizzle-1.spec.ts`](test-deps/drizzle-1/specs/read-migration-files.drizzle-1.spec.ts)) |
| RLS на таблице drizzle | `.enableRLS()` | `.enableRLS()` ещё работает и объявлен устаревшим в пользу `pgTable.withRLS(...)` ([документация drizzle](https://orm.drizzle.team/docs/rls)) |
| формат модулей drizzle-orm | CommonJS и ESM | только ESM: этот CommonJS-пакет загружает его через `require` ES-модуля (Node.js 24); настройка jest (CommonJS) обязана преобразовывать файлы drizzle-orm, как это делает [`jest.drizzle-1.config.js`](jest.drizzle-1.config.js) |
| что проверено здесь | полный набор, наборы реплики и PgBouncer, typecheck, публикуемые декларации, матрица потребителей | полный набор (второй прогон `pnpm test`), typecheck, публикуемые декларации |

API пакета на обеих линиях одинаковый.

## Проверка

- `pnpm test` прогоняет набор дважды, один прогон за другим: против drizzle-orm 0.45 (корневая devDependency) и против 1.0 (пакет рабочего пространства `test-deps/drizzle-1`, `jest.drizzle-1.config.js`); `src/drizzle-line.drizzle-045.spec.ts` и `test-deps/drizzle-1/specs/drizzle-line.drizzle-1.db.spec.ts` доказывают, что каждый прогон загружает свою линию, в том числе внутри `@hoshinotatsuya/pg-runtime`. `pnpm typecheck` компилирует исходники, спеки и примеры ещё и против 1.0, а публикуемые декларации — против обеих линий (`scripts/check-public-types.sh`).
- `pnpm test` — группы jest-groups на одноразовом Postgres 17.12 в docker (`scripts/with-postgres.sh`; в CI — сервис). Наборы с базой работают под РОЛЬЮ ПРИЛОЖЕНИЯ без суперправ и BYPASSRLS, которая ещё и владелец таблиц (самая строгая раскладка: без FORCE она политик не проходила бы). Отдельная проверка показывает, что под суперпользователем изоляция не проверяется (он видит все строки без контекста), и `assertScopeReady` это ловит. Набор каталога (`catalog.db.spec.ts`) строит каждый обход — таблицу через `DO $$`, материализованное представление с `REFRESH` в области, внешний ключ с каскадом, `TRUNCATE`, роль входа с BYPASSRLS, `pg_execute_server_program`, недетерминированную колацию, наследника, правило — и показывает и сам обход, и то, что проверка его называет.
- Тот же набор — на Postgres 15, 16, 18 и 19 (`PG_TEST_IMAGE=postgres:15-alpine pnpm test`): CREATEROLE ниже 16 (в том числе через членство) проверяется настоящим сервером 15, членство без INHERIT и SET — 16+. Набор прав владельца (`owner-rights.db.spec.ts`) строит каждый обход настоящим — функцию `SECURITY DEFINER` суперпользователя, процедуру, функцию роли сквозного доступа, триггер и событийный триггер, параметр области в определении функции, LEAKPROOF с notice, внешнюю таблицу через сопоставление пользователя — и чистую базу с 30+ расширениями contrib, где отказа быть не должно.
- Раскладки миграций — по ответам самих инструментов: `scripts/layout-oracle.sh` (docker, внутренняя сеть) применяет фикстуры `src/testing/layout-oracle` golang-migrate, dbmate и Flyway к Postgres и записывает, что применено и в каком порядке; `read-migration-files.oracle.spec.ts` сверяет с этим гейт без docker. Журнал drizzle — настоящим мигратором drizzle-orm (`drizzle-journal.drizzle-045.db.spec.ts`).
- Договор типов — `type-contract.spec.ts`: компилятор на `src/testing/type-contract/usage.ts` (число для uuid-области, `resetSession: false` — ошибки типов).
- `pnpm test:pgbouncer` — настоящий PgBouncer в transaction mode (`scripts/with-pgbouncer.sh`, одно серверное соединение на всех клиентов): соседи по соединению видят только свою область; `set_config(…, false)` параметром и литералом — отказ pg-runtime до отправки, в обход фильтра (`EXECUTE` в DO) — не доживает до соседа (сброс `resetAppSettings` pg-runtime); временная таблица без `ON COMMIT DROP` — отказ до отправки, в обход фильтра — `SessionStateLeakError` после COMMIT, и соседу она видна (поэтому под пулером только `ON COMMIT DROP`).
- `pnpm test:replica` — основной сервер и горячая реплика (`scripts/with-replica.sh`, потоковая репликация): на реплике эталон не построить — `undetermined`, с `canonicalFrom` основного — готово; `withScope` на реплике читает только свою область.
- Замёрзшая сеть (`FaultProxy` из `@hoshinotatsuya/fault-kit`) и блокировка каталога — потолок `timeoutMs`; внешняя таблица `postgres_fdw` — RLS не поддерживает, проверка это называет.
- `pnpm test:consumers` — собранный пакет в проектах commonjs, node16, nodenext, bundler+ESM, nodenext+ESM: tsc, рантайм входов (`/gate` — вне jest), ts-jest (`/gate/jest`); с pg-runtime 0.14.1, 0.13.2, 0.11.0, 0.10.0 и 0.9.1; и проекты, где рядом стоит только `pg`: `/check` и команда `project-scope` запускаются, корневой вход без pg-runtime падает и называет её.
- `pnpm test` сначала собирает пакет: спека CLI запускает СОБРАННУЮ команду дочерним процессом против настоящего Postgres и в каждом запуске ищет пароль (со спецсимволами URL) в stdout, stderr и файлах отчётов.
- Замеры раздела [Цена](#цена): `pnpm build && scripts/with-postgres.sh node bench/withscope-cost.cjs`, `pnpm build && scripts/with-postgres.sh node bench/policy-cost.cjs`, `pnpm build && scripts/with-postgres.sh node bench/session-probe-parts.cjs` и `pnpm build && PG_POOLER_POOL_SIZE=8 scripts/with-pgbouncer.sh node bench/withscope-pooler-throughput.cjs`; числа раздела сняты на 15.20 — допишите перед любой из команд `PG_TEST_IMAGE=postgres:15.20-alpine`.

Мутации (каждая — снятая правка, прогон своих спек):

| Дефект | Мутация (снятая правка) | Спека | Красных |
|---|---|---|---|
| имя колонки по линии drizzle-orm | определение «у базы есть `casing`» всегда «да» / всегда «нет» | гейт схемы, 1.0 / 0.45 | 2 из 3 / 1 из 2 |
| текст `sql` в представлении на drizzle-orm 1.0 (одна строка вместо списка) | читается только список строк | гейт схемы, прогон 1.0 | 1 из 7 |
| порядок каталогов drizzle-kit 1.0 | `sort()` вместо `localeCompare` | чтение миграций + сверка с читателем drizzle 1.0 | 2 из 13 |
| внешний ключ мимо RLS | проверка «ключ в паре колонок области» в проходе по каталогу / в гейте | каталог / обходы гейта | 1 из 15 / 1 из 16 |
| материализованное представление, представление без `security_invoker`, цепочка представлений, правило | каждое снято в каталоге; в гейте; в гейте схемы | каталог / обходы гейта / гейт схемы | ≥ 1 каждая |
| `SELECT … INTO` | гейт не видит оператор | обходы гейта | 1 из 16 |
| таблица мимо списка (`DO $$`) | отношения с колонкой области не выбираются / фильтр «есть доступ» снят | каталог | 1 / 2 из 15 |
| TRUNCATE | нет проверки права / нет `REVOKE` в `scopePolicySql` | каталог / изоляция | 2 из 15 / 1 из 21 |
| `session_user` | проверяется только `current_user` / политика «на роль» — только для него | каталог | 1 / 1 из 15 |
| `pg_*_server_*` | встроенные роли не считаются эскалацией | каталог | ≥ 1 из 15 |
| недетерминированная колация | проверка снята | каталог | 1 из 15 |
| роль сквозного доступа в `withScope` | политика сквозного доступа `true`; её форма не сверяется в `assertScopeReady`; в гейте | изоляция / каталог / обходы гейта | 4 из 21 / 1 из 15 / 2 из 16 |
| `casing` drizzle | имя по ключу поля; без отказа на неоднозначность | гейт схемы | 1 / 1 из 5 |
| `/gate` тянет `@jest/globals` | `scopeCoverageGate` снова в `/gate` | входы вне jest | 1 из 4 |
| гейт миграций: чужая политика, текст целиком, `standard_conforming_strings`, ROLLBACK, элементы `CREATE SCHEMA`, UESCAPE, `U&"…"`, SET SCHEMA, GRANT, BYPASSRLS, SECURITY DEFINER, IF NOT EXISTS | каждое снято по отдельности | обходы гейта | 4 / 1 / 1 / 1 / 1 / 1 / 1 / 1 / 1 / 1 / 1 / 1 из 16 |
| сессионный `SET` в работе | сброс сессионных значений снят (`withScope` / `withCrossScope`) | изоляция / сквозной доступ | 1 из 21 / 1 из 7 |
| смена контекста и причины в работе | проверка контекста / причины снята; проверка в `withCrossScope` снята; транзакция с пойманной ошибкой | изоляция / сквозной доступ | 1 / 2 из 21 / 2 из 7 / 1 из 21 |
| `localSettings` | регистр имени / `role` и `session_authorization` не запрещены | изоляция | 1 / 1 из 21 |
| наследники | `pg_inherits` не обходится | каталог | 1 из 15 |
| пул только для чтения, реплика | `BEGIN` без `READ WRITE` / `canonicalFrom` не читается | каталог | 1 / 1 из 15 |
| имена производных от `setting` | суффиксы не запрещены | описание области | 2 из 15 |
| значение области | невидимые символы / `-0` / значение в тексте отказа (scopeIdText, `assertScopeReady`, `ScopeConflictError`) | значение / готовность / изоляция | 5 / 1 / 1 из 25, 1 из 13, 1 из 21 |
| потолок `assertScopeReady` | потолок 60 с вместо `timeoutMs` / соединение не уничтожается по потолку / выданное после потолка не уничтожается | каталог | 1 / 1 / 1 из 15 |
| отказ с пустым перечнем читался как «готово» | `assertScopeReady` бросает всегда | готовность | 6 из 13 |
| RENAME/DROP COLUMN колонки области | снятие колонки не снимает «таблица области» | обходы гейта | 1 / 1 из 16 |
| вложенный `withScope` на другом пуле | любая рамка считается внешней | изоляция | 1 из 21 |
| предок по наследованию без колонки области | предки не обходятся (каталог) / связь INHERITS и ALTER TABLE … INHERIT не судится (гейт) | пути доступа / обходы гейта | 1 из 13 / 1 и 1 из 21 |
| права на колонки, роль без INHERIT (SET ROLE) | `has_any_column_privilege` снят / права только `current_user` | пути доступа | 1 / 1 из 13 |
| REPLICATION, CREATEROLE ниже 16, EXECUTE на функции чтения файлов | у самой роли / у роли, в которую она входит / в гейте; CREATEROLE — на Postgres 15; функции — пустой список | пути доступа / обходы гейта | 1 / 1 из 13, 1 из 21; 1 из 13 (15); 1 из 13 |
| каскад из общей таблицы | каскады не читаются / любое право на общую таблицу считается правом изменения | пути доступа | 1 / 1 из 13 |
| представление роли сессии | безопасное отвергается / чужое считается своим | пути доступа | 1 / 1 из 13 |
| varchar, имена в смешанном регистре | тип сверяется без `regtype` / имена только в нижнем регистре | пути доступа | 1 / 1 из 13 |
| политика сквозного доступа на чужие роли | роли не сверяются | пути доступа | 1 из 13 |
| временные таблицы и курсоры между областями | нет `resetSession` / `resetSession: false` принимается | изоляция | 1 / 1 из 24 |
| запрос, отложенный работой | ограда снята / свойство `query` не возвращается | изоляция | 2 / 21 из 24 |
| сессионный `set_config` под пулером | сброс только без пулера | изоляция | 1 из 24 |
| уборка стирала параметры connect (pg-runtime 0.6.0, `RESET ALL`) | pg-runtime 0.6.0 вместо 0.7.0 / пакет задаёт `sessionBaseline: 'defaults'` | изоляция | 2 из 28 / 2 из 28 |
| сброс под пулером отвергался фильтром pg-runtime 0.7.0 (любой `withScope` под `transactionPooler` — `PoolerIncompatibleError`); теперь сброс — `resetAppSettings` pg-runtime 0.7.1 | `resetAppSettings` снят в `withScope` / в `withCrossScope` / параметры области не добавляются к именам вызывающего | изоляция / PgBouncer | 1 из 37 и 2 из 5 / 0 из 37 (без пулера уборку делает `resetSession`) и 1 из 5 / 1 из 37 и 3 из 5 |
| значение, оставленное в обход фильтра (`EXECUTE` в DO) | сброс сессионных значений снят (`withScope` и `withCrossScope`) | изоляция / PgBouncer | 1 из 28 / 3 из 5 |
| контекст сессии сквозного доступа до вызова | проверка снята | сквозной доступ | 1 из 8 |
| состав и порядок миграций | журнал drizzle не соблюдается / файл вне журнала принимается / версии Flyway строками / U… читается / *.down.sql читается / dbmate целиком / без раскладки — сортировка | раскладки миграций | 1 / 1 / 3 / 1 / 1 / 1 / 1 из 7 |
| ALTER POLICY (вывод drizzle-kit 0.31.10) | ALTER POLICY не меняет форму политики | раскладки миграций / обходы гейта | 1 из 7 / 1 из 21 |
| notScoped в гейте схемы | допущение не читается / «not needed» не снимается | гейт схемы / покрытие | 1 из 6 / 1 из 6 |
| CREATE ROLE … IN ROLE, ALTER GROUP … ADD USER | формы не читаются | обходы гейта | 1 / 1 из 21 |
| внешний ключ без колонок родителя | первичный ключ родителя не учитывается | обходы гейта | 2 из 21 |
| `timeoutMs` > 2^31−1, `canonicalFrom` — тот же пул | потолок не проверяется / второе соединение того же пула | пути доступа | 1 / 1 из 13 |
| значение области | пробел по краям / не NFKC / Default_Ignorable | значение | 2 / 2 / 1 из 32 |
| ALTER VIEW SET/RESET, правило на таблице и на представлении, короткая причина | каждое снято | обходы гейта | 2 / 1 / 1 / 1 из 21 |
| внешняя таблица в списке | relkind не сверяется | пути доступа | 1 из 13 |
| SECURITY DEFINER в каталоге | ветка триггера / изменяемость по любому праву / владелец-суперпользователь и BYPASSRLS / владелец — член роли сквозного доступа / событийный триггер | права владельца | 1 / 1 / 1 / 1 / 1 из 12 |
| параметр области в определении функции, LEAKPROOF, сопоставление пользователя | параметр не сверяется / без `lower` / LEAKPROOF не читается / сопоставления не читаются / без PUBLIC | права владельца | 1 / 1 / 1 / 1 / 1 из 12 |
| причина на роли, CREATEROLE через членство, `USING (false)`, REFERENCES/TRIGGER | проверка причины снята / CREATEROLE через членство (Postgres 15) / политика «ничего не открывает» снова чужая / REFERENCES, TRIGGER — снова доступ | права владельца | 1 / 1 / 1 / 1 из 12 |
| членство Postgres 16+ | любое членство как доступ / ADMIN OPTION не считается (Postgres 17) | права владельца | 1 / 1 из 12 |
| гейт: права владельца | итог по цепочке вызовов / EXPLAIN ANALYZE / `SET search_path` / `set_config` / GRANT EXECUTE / CREATEROLE / OWNER TO / динамический SQL / язык тела | права владельца в гейте | 3 / 1 / 1 / 1 / 1 / 1 / 1 / 1 / 1 из 7 |
| раскладки против ответов инструментов | обход подкаталогов / расширения golang-migrate / dbmate числами / `1.0` = `1` / R__ по пути / `_` в описании / суффикс в регистре / повтор версии / якоря `^` и `$` (golang-migrate, dbmate, Flyway) / файл в подкаталоге / чужое имя | ответы инструментов | 2 / 1 / 2 / 1 / 2 / 1 / 1 / 6 / по 1 / 2 / 7 из 36 |
| журнал drizzle, dbmate без маркера, неизвестная раскладка, ссылка на каталог | `when` не строго / `when` не число / маркер не обязателен / операторы до маркера / раскладка не сверяется / ссылка разрешена | раскладки миграций | по 1 из 10 |
| значение и причина | одиночный суррогат / пустое text, varchar / суррогат в причине | значение / сквозной доступ | 2 / 2 из 36, 1 из 8 |
| другая область на том же пуле; сессионная причина под пулером | проверка снята / сброс причины в `withCrossScope` снят | изоляция / PgBouncer | 1 из 26 / 1 из 5 |
| договор типов | `ScopeId` пропускает число / `resetSession: boolean` / `ScopeReadyOptions` не экспортирован | договор типов | 1 / 1 / 1 из 1 |
| миграция данных после FORCE (0.5.0) | проверка «таблица под FORCE» снята / цель `INSERT` читается как источник | гейт миграций | 1 / 1 из 24 |
| `sessionStateCheck: false` под пулером (0.5.0) | проба навязывается под пулером | изоляция | 1 из 32 |
| ограничивающая политика по пользователю (0.5.0) | любая чужая политика считается разрешающей | готовность | 2 из 16 |

Спеки мутаций 0.1.0 (генератор без FORCE, `WITH CHECK (true)`, политика без `NULLIF`, сессионный `SET`, каждая проверка `assertScopeReady` и гейта) остаются в наборе. Перед правками 0.2.0 новые спеки прогнаны на коде 0.1.0: 51 красный из 146. Второй круг: новые и изменённые спеки на первой редакции 0.2.0 — 28 красных из 145.

## Безопасность

Об уязвимостях сообщайте закрыто, как описано в [SECURITY.md](./SECURITY.md); пожалуйста, не открывайте для этого публичный issue.

## Лицензия

[MIT](LICENSE) © 2026 Hoshino Tatsuya
