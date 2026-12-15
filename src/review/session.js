import { uid } from '../host/bridge.js';
import { iso } from '../host/values.js';
import { newStats } from './metrics.js';

function newSession(name, kind, size) {
  return {
    id: uid(),
    startedAt: iso(),
    endedAt: null,
    source: { name, kind, sizeBytes: size },
    adapter: null,
    capabilities: {},
    draft: '',
    records: [],
    events: [],
    performance: [],
    dropped: { events: 0, performance: 0 },
    metricsSource: null,
    performanceHistory: { bucketMs: 5000, overall: newStats(), buckets: [] },
  };
}

export { newSession };
