import type { ChangePoint } from '../types/change-point.type';
import type { ChangeRights } from '../types/change-rights.type';

/** The role has the right to make this change (`role` is an oid or `session`). */
export function mayChange(rights: ChangeRights, role: string, point: ChangePoint): boolean {
  const columns = rights.get(`${role}/${point.relation}/${point.event}`);
  return (
    columns !== undefined &&
    (columns === null || point.columns === null || point.columns.some((column) => columns.includes(column)))
  );
}
