import { closeDatabasePool, getDatabasePool } from '../db/pool.mjs';
import { DataRequestRepository } from '../db/data-request-repository.mjs';

const requestId = process.env.DATA_REQUEST_ID;
const operatorId = process.env.DATA_REQUEST_OPERATOR_ID;
const reasonCode = process.env.DATA_REQUEST_RETRY_REASON_CODE;

if (!requestId || !operatorId || !reasonCode) {
  process.stderr.write('Set DATA_REQUEST_ID, DATA_REQUEST_OPERATOR_ID and DATA_REQUEST_RETRY_REASON_CODE in the operator environment.\n');
  process.exitCode = 2;
} else {
  try {
    const repository = new DataRequestRepository(getDatabasePool());
    const result = await repository.requeueFailedDataRequestAtomically({ requestId, operatorId, reasonCode });
    if (result.status === 'requeued') {
      process.stdout.write('The terminally failed data request was returned to pending. This does not mean the request has completed.\n');
    } else {
      process.stderr.write(`Data request recovery was not applied (${result.status}). No request was marked complete.\n`);
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write('Data request recovery failed. Detailed database diagnostics are intentionally suppressed.\n');
    process.exitCode = 1;
  } finally {
    await closeDatabasePool().catch(() => {});
  }
}
