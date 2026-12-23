import { SQL_QUALIFIED_SOURCE } from './sql-qualified-source.constant';

/** A type name: one or more words (`double precision`, `timestamp with time zone`), a modifier, an array. */
export const SQL_TYPE_SOURCE =
  '(?:DOUBLE PRECISION|(?:CHARACTER|CHAR|BIT) VARYING|TIME(?:STAMP)?(?: ?\\(\\d+\\))? WITH(?:OUT)? TIME ZONE|' +
  `${SQL_QUALIFIED_SOURCE})(?: ?\\([\\d, ]*\\))?(?: ?\\[\\d*\\])*`;
