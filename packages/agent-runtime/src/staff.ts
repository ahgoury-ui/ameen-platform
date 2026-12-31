/** Whether a caller is a member of staff who signed in themselves and may do this. Asked at every act. */
import { ErrorCodes, PlatformError, isPlatformError, type IdentityPort, type Principal, type TenantScope } from '@ameen/kernel';

/** Everyone a caller counts as: themselves, and the person behind them. */
export const personsOf = ({ id, responsible }: Pick<Principal, 'id' | 'responsible'>): string[] => (responsible === undefined ? [id] : [id, responsible.id]);

/** Rejects for anybody else. `note` puts the refusal on record first. */
export async function asStaff(identity: Pick<IdentityPort, 'authorize'> | undefined, scope: TenantScope, principal: Principal, permission: string, note: () => Promise<void>): Promise<void> {
  try {
    if (!identity || principal?.kind !== 'staff' || principal.tenantId !== scope.tenantId) throw new PlatformError(ErrorCodes.FORBIDDEN, 'runtime: not_staff', { details: { reason: 'not_staff' } });
    await identity.authorize(scope, principal, permission);
  } catch (error) {
    if (isPlatformError(error) && error.code === ErrorCodes.FORBIDDEN && typeof principal?.id === 'string') await note();
    throw error;
  }
}
