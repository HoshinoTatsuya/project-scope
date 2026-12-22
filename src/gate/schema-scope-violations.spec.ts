import { eq, sql } from 'drizzle-orm';
import {
  alias,
  integer,
  pgMaterializedView,
  pgSchema,
  pgTable,
  pgView,
  serial,
  text,
  uuid,
} from 'drizzle-orm/pg-core';

import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { defineProjectScope } from '../scope/define-project-scope';
import { schemaScopeViolations } from './schema-scope-violations';

const audit = pgSchema('audit');

/** The project schema: the field name and the column name in the database differ — the name in the database is compared. */
const schema = {
  items: pgTable('items', { id: serial('id').primaryKey(), projectId: uuid('project_id').notNull() }),
  events: audit.table('events', { id: serial('id'), projectId: uuid('project_id') }),
  plain: pgTable('plain', { id: serial('id'), body: text('body') }),
  // The field is named like the scope column, but the column in the database is not.
  decoy: pgTable('decoy', { project_id: integer('owner_project') }),
  notATable: { project_id: 'x' },
};

const scopeOf = (tables: string[]) =>
  defineProjectScope({
    setting: 'app.project_id',
    column: 'project_id',
    columnType: SCOPE_COLUMN_TYPE.uuid,
    tables,
  });

describe('schemaScopeViolations', () => {
  it('each table with the scope column is in the list — clean; the sample is all tables of the schema', () => {
    expect(schemaScopeViolations(scopeOf(['items', 'audit.events']), schema)).toEqual({
      violations: [],
      tables: ['audit.events', 'decoy', 'items', 'plain'],
      scopedTables: ['audit.events', 'items'],
      usedNotScoped: [],
    });
  });

  it('a table with the scope column outside the list is a violation (a new table does not fall out silently)', () => {
    expect(schemaScopeViolations(scopeOf(['items']), schema).violations).toEqual([
      'schema: audit.events with the column project_id is not in the scope list — the protection does not cover it',
    ]);
  });

  it('a listed table without the column or outside the schema is a violation; an array of modules and a repeated table', () => {
    expect(
      schemaScopeViolations(scopeOf(['items', 'audit.events', 'plain', 'gone']), [
        schema,
        { again: schema.items },
      ]).violations,
    ).toEqual([
      'schema: gone is in the scope list, but it is not in the schema',
      'schema: plain is in the scope list, but it has no column project_id',
    ]);
    expect(() => schemaScopeViolations(scopeOf(['items']), null)).toThrow('exports object');
  });

  it('a materialized view with the scope column is a violation; a view only without securityInvoker', () => {
    const items = schema.items;
    const views = {
      itemsMv: pgMaterializedView('items_mv').as((qb) => qb.select().from(items)),
      itemsOwner: pgView('items_owner').as((qb) => qb.select().from(items)),
      itemsInvoker: pgView('items_invoker')
        .with({ securityInvoker: true })
        .as((qb) => qb.select().from(items)),
      plainView: pgView('plain_view').as((qb) => qb.select().from(schema.plain)),
      existing: pgView('legacy', { projectId: uuid('project_id') }).existing(),
    };
    expect(
      schemaScopeViolations(scopeOf(['items', 'audit.events']), { ...schema, ...views }).violations,
    ).toEqual([
      'schema: the materialized view items_mv with the column project_id — it has no RLS, REFRESH carries the rows out to everyone',
      'schema: the view items_owner with the column project_id without .with({ securityInvoker: true }) — the policies would be applied to its owner',
    ]);
  });

  it('a view whose query reads a scope table without the column in the selection (an aggregate) is a violation; the twins are clean', () => {
    const { items, plain } = schema;
    const views = {
      total: pgView('items_total').as((qb) => qb.select({ n: sql<number>`count(*)`.as('n') }).from(items)),
      totalMv: pgMaterializedView('items_total_mv').as((qb) =>
        qb.select({ n: sql<number>`count(*)`.as('n') }).from(items),
      ),
      raw: pgView('items_raw', { n: integer('n') }).as(sql`select count(*) as n from items`),
      rawRef: pgView('items_raw_ref', { n: integer('n') }).as(sql`select count(*) as n from ${items}`),
      // The scope table is only in the condition.
      filtered: pgView('plain_filtered').as((qb) =>
        qb
          .select({ body: plain.body })
          .from(plain)
          .where(sql`exists (select 1 from ${items} where ${items.id} = ${plain.id})`),
      ),
      // The scope table is only in a subquery.
      sub: pgView('items_sub').as((qb) => {
        const ids = qb.select({ id: items.id }).from(items).as('ids');
        return qb.select({ n: sql<number>`count(*)`.as('n') }).from(ids);
      }),
      // A view over a view with securityInvoker: the outer one runs with the rights of its owner.
      outer: pgView('items_outer', { n: integer('n') }).as(sql`select n from items_total_invoker`),
      inner: pgView('items_total_invoker')
        .with({ securityInvoker: true })
        .as((qb) => qb.select({ n: sql<number>`count(*)`.as('n') }).from(items)),
      // Twins.
      plainTotal: pgView('plain_total').as((qb) =>
        qb.select({ n: sql<number>`count(*)`.as('n') }).from(plain),
      ),
      invoker: pgView('items_total_inv2')
        .with({ securityInvoker: true })
        .as((qb) => qb.select({ n: sql<number>`count(*)`.as('n') }).from(items)),
    };
    expect(
      schemaScopeViolations(scopeOf(['items', 'audit.events']), { ...schema, ...views }).violations,
    ).toEqual([
      'schema: the materialized view items_total_mv over the scope table items (its query reads it) — it has no RLS, REFRESH carries the rows out to everyone',
      'schema: the view items_outer over the scope table items (its query reads it) without .with({ securityInvoker: true }) — the policies would be applied to its owner',
      'schema: the view items_raw over the scope table items (its query reads it) without .with({ securityInvoker: true }) — the policies would be applied to its owner',
      'schema: the view items_raw_ref over the scope table items (its query reads it) without .with({ securityInvoker: true }) — the policies would be applied to its owner',
      'schema: the view items_sub over the scope table items (its query reads it) without .with({ securityInvoker: true }) — the policies would be applied to its owner',
      'schema: the view items_total over the scope table items (its query reads it) without .with({ securityInvoker: true }) — the policies would be applied to its owner',
      'schema: the view plain_filtered over the scope table items (its query reads it) without .with({ securityInvoker: true }) — the policies would be applied to its owner',
    ]);
  });

  it('a joined table, an alias and sql.identifier are read as the table; a column or an alias with its name is not', () => {
    const { items, events, plain } = schema;
    const aliased = alias(items, 'a');
    const violated = (view: unknown) =>
      schemaScopeViolations(scopeOf(['items', 'audit.events']), { ...schema, view }).violations;
    for (const [view, table] of [
      [
        pgView('v').as((qb) =>
          qb.select({ id: plain.id }).from(plain).innerJoin(items, eq(items.id, plain.id)),
        ),
        'items',
      ],
      [
        pgView('v').as((qb) =>
          qb.select({ id: plain.id }).from(plain).leftJoin(events, eq(events.id, plain.id)),
        ),
        'audit.events',
      ],
      [pgView('v').as((qb) => qb.select({ id: aliased.id }).from(aliased)), 'items'],
      [
        pgView('v').as((qb) =>
          qb.select({ id: plain.id }).from(plain).innerJoin(aliased, eq(aliased.id, plain.id)),
        ),
        'items',
      ],
      [pgView('v', { id: integer('id') }).as(sql`select id from ${sql.identifier('items')}`), 'items'],
      // Only through the object: an alias of a table, and an expression with a name.
      [
        pgView('v', { id: integer('id') }).as(
          sql`select id from ${plain} where exists (select 1 from ${aliased})`,
        ),
        'items',
      ],
      [
        pgView('v', { n: integer('n') }).as(
          sql`select ${sql`(select count(*) from ${items})`.as('n')} from ${plain}`,
        ),
        'items',
      ],
      [
        pgView('v', { id: integer('id') }).as(
          sql`select 1 from ${plain}, ${sql.identifier('audit')}.${sql.identifier('events')}`,
        ),
        'audit.events',
      ],
    ] as const) {
      expect(violated(view)).toEqual([
        `schema: the view v over the scope table ${table} (its query reads it) without .with({ securityInvoker: true }) — the policies would be applied to its owner`,
      ]);
    }
    const stats = pgTable('stats', { id: integer('id'), items: integer('items') });
    for (const view of [
      pgView('v').as((qb) => qb.select({ items: stats.items }).from(stats)),
      pgView('v').as((qb) => qb.select({ n: sql<number>`count(*)`.as('items') }).from(stats)),
      pgView('v').as((qb) => {
        const items = qb.select({ id: stats.id }).from(stats).as('items');
        return qb.select({ id: items.id }).from(items);
      }),
    ]) {
      expect(violated(view)).toEqual([]);
    }
  });

  it('notScoped: the schema gate does not judge a view with a reason and reports that the entry was needed', () => {
    const itemsMv = pgMaterializedView('items_mv', { projectId: uuid('project_id') }).existing();
    const report = schemaScopeViolations(
      scopeOf(['items', 'audit.events']),
      { ...schema, itemsMv },
      { notScoped: { items_mv: 'the aggregate is read only by the cross-scope access role' } },
    );
    expect(report.violations).toEqual([]);
    expect(report.usedNotScoped).toEqual(['items_mv']);
    // A twin: without the entry the same view is a violation.
    expect(
      schemaScopeViolations(scopeOf(['items', 'audit.events']), { ...schema, itemsMv }).violations,
    ).toHaveLength(1);
  });

  it('notScoped in a direct call: a short reason (also one of invisible characters) and an unneeded entry are violations; the twin is clean', () => {
    const itemsMv = pgMaterializedView('items_mv', { projectId: uuid('project_id') }).existing();
    const judged = (notScoped: Record<string, string>) =>
      schemaScopeViolations(scopeOf(['items', 'audit.events']), { ...schema, itemsMv }, { notScoped })
        .violations;
    expect(judged({ items_mv: 'the aggregate is read only by the cross-scope access role' })).toEqual([]);
    expect(judged({ items_mv: 'legacy' })).toEqual([
      'allowance items_mv: the reason is shorter than 20 characters — explain why',
    ]);
    // Zero-width spaces and the filler U+3164 do not add up to the threshold.
    expect(judged({ items_mv: `ok${'\u200b'.repeat(20)}${'\u3164'.repeat(5)}` })).toEqual([
      'allowance items_mv: the reason is shorter than 20 characters — explain why',
    ]);
    expect(
      judged({
        items_mv: 'the aggregate is read only by the cross-scope access role',
        gone: 'the table was removed from the project schema long ago',
      }),
    ).toEqual(['notScoped.gone: not needed — remove the entry']);
  });
});
