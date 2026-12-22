import { SQL_IDENTIFIER_SOURCE } from './sql-identifier-source.constant';

/** `name`, `schema.name` or `database.schema.name`. */
export const SQL_QUALIFIED_SOURCE = `${SQL_IDENTIFIER_SOURCE}(?: ?\\. ?${SQL_IDENTIFIER_SOURCE}){0,2}`;
