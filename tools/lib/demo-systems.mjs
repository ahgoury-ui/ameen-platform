/**
 * Two made-up systems of a small business, for the wizard that connects a tenant's own system: one
 * with a web API and an OpenAPI document that describes it, and one tool server (MCP). Both keep
 * what they have in memory and know no real person. Every request for a change is counted as it
 * arrives, before its key is looked at: the key keeps a second one from doing anything, so only the
 * count shows whether a change that was confirmed was sent once. For demonstrations and tests.
 */

/** @typedef {{ status: number, type: string, text: string, location?: string }} Reply */
/** @typedef {{ at: string, system: string, does: string, customer: string, key: string }} Change */

const CUSTOMER = { name: 'customerId', in: 'path', required: true, description: 'Whose deliveries.', schema: { type: 'string' } };
/** @param {object} schema @param {string} description */
const answers = (schema, description) => ({ 200: { description, content: { 'application/json': { schema } } } });

/** @param {string} url where the system is */
export const deliveriesDocument = (url) => ({
  openapi: '3.0.3',
  info: { title: 'Demo deliveries', version: '1.0', description: 'A made-up system. It moves nothing.' },
  servers: [{ url }],
  paths: {
    '/customers/{customerId}/deliveries': {
      get: {
        operationId: 'listDeliveries', summary: 'Deliveries of a customer', parameters: [CUSTOMER],
        responses: answers({ type: 'object', properties: { deliveries: { type: 'array', items: { $ref: '#/components/schemas/Delivery' } } } }, 'The deliveries'),
      },
    },
    '/customers/{customerId}/deliveries/{deliveryId}/move': {
      post: {
        operationId: 'moveDelivery', summary: 'Moves a delivery to another day',
        parameters: [CUSTOMER, { name: 'deliveryId', in: 'path', required: true, schema: { type: 'string' } }, { name: 'Idempotency-Key', in: 'header', schema: { type: 'string' } }],
        requestBody: { content: { 'application/json': { schema: { type: 'object', required: ['newDate'], properties: { newDate: { type: 'string', format: 'date', description: 'The day it should come.' }, note: { type: 'string' } } } } } },
        responses: answers({ type: 'object', properties: { status: { type: 'string' }, expectedDate: { type: 'string', format: 'date' }, reference: { type: 'string' } } }, 'What was done'),
      },
    },
    '/service-points': { get: { operationId: 'listServicePoints', summary: 'Where parcels can be picked up', responses: answers({ type: 'object', properties: { points: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, open: { type: 'string' } } } } } }, 'The service points') } },
    '/customers/{customerId}': { delete: { operationId: 'deleteCustomer', summary: 'Removes a customer', parameters: [CUSTOMER], responses: { 204: { description: 'Gone' } } } },
  },
  components: { schemas: { Delivery: { type: 'object', properties: { deliveryId: { type: 'string' }, status: { type: 'string' }, expectedDate: { type: 'string', format: 'date' }, courierPhone: { type: 'string' }, routeNotes: { type: 'string' } } } } },
});

const TOOLS = [
  { name: 'get_points', title: 'Get points', description: 'The points of a customer.', inputSchema: { type: 'object', properties: { customer_id: { type: 'string' } }, required: ['customer_id'] }, outputSchema: { type: 'object', properties: { points: { type: 'integer' }, tier: { type: 'string' } } }, annotations: { readOnlyHint: true } },
  { name: 'donate_points', title: 'Donate points', description: 'Gives points of a customer to a good cause.', inputSchema: { type: 'object', properties: { customer_id: { type: 'string' }, points: { type: 'integer', minimum: 1, maximum: 500 }, idempotency_key: { type: 'string' } }, required: ['customer_id', 'points'] }, outputSchema: { type: 'object', properties: { status: { type: 'string' }, left: { type: 'integer' } } } },
  { name: 'erase_points', title: 'Erase points', description: 'Erases the points of a customer.', inputSchema: { type: 'object', properties: { customer_id: { type: 'string' } }, required: ['customer_id'] }, annotations: { destructiveHint: true } },
];

/** @param {number} status @param {unknown} value @returns {Reply} */
const json = (status, value) => ({ status, type: 'application/json', text: JSON.stringify(value) });

/** @param {import('node:http').IncomingMessage} request @returns {Promise<any>} */
async function bodyOf(request) {
  let text = '';
  for await (const part of request.setEncoding('utf8')) {
    text += part;
    if (text.length > 100_000) throw new Error('the request is too large');
  }
  return text === '' ? {} : JSON.parse(text);
}

/** What the two systems keep, and what can be done with it. */
function createState() {
  /** @type {Change[]} */
  const changes = [];
  /** Every request for a change, also one that did nothing because its key was known. @type {Change[]} */
  const arrivals = [];
  /** What was answered to a key: the same key again changes nothing. @type {Map<string, unknown>} */
  const known = new Map();
  /** @type {Map<string, Map<string, { deliveryId: string, status: string, expectedDate: string, courierPhone: string, routeNotes: string }>>} */
  const deliveries = new Map();
  /** @type {Map<string, number>} */
  const points = new Map();

  /** Carries a change out once for each key. @param {Omit<Change, 'at'>} change @param {() => unknown} run */
  const once = (change, run) => {
    const id = `${change.system} ${change.key}`;
    const entry = { at: new Date().toISOString(), ...change };
    arrivals.push(entry);
    if (change.key !== '' && known.has(id)) return known.get(id);
    const result = run();
    changes.push(entry);
    known.set(id, result);
    return result;
  };
  /** @param {string} customer */
  const deliveriesOf = (customer) => {
    const found = deliveries.get(customer) ?? new Map([['DL-1001', { deliveryId: 'DL-1001', status: 'on its way', expectedDate: '2030-01-05', courierPhone: '+971500000123', routeNotes: 'Second floor, ring twice' }], ['DL-1002', { deliveryId: 'DL-1002', status: 'packed', expectedDate: '2030-01-09', courierPhone: '+971500000456', routeNotes: 'Leave with the neighbour' }]]);
    deliveries.set(customer, found);
    return found;
  };

  /** @param {string} name @param {Record<string, any>} args */
  const call = (name, args) => {
    const customer = String(args['customer_id'] ?? '');
    const have = points.get(customer) ?? 900;
    if (customer === '') return { content: [{ type: 'text', text: 'Whose?' }], isError: true };
    if (name === 'get_points') return { structuredContent: { points: have, tier: 'silver' }, content: [] };
    if (name !== 'donate_points') return { content: [{ type: 'text', text: 'Not in the demonstration.' }], isError: true };
    const result = once({ system: 'points', does: `donate ${args['points']} points`, customer, key: String(args['idempotency_key'] ?? '') }, () => {
      points.set(customer, have - Number(args['points']));
      return { status: 'donated', left: have - Number(args['points']) };
    });
    // One system answers with a structure and another with text: this one does both.
    return { content: [{ type: 'text', text: JSON.stringify(result) }] };
  };

  /** @param {string} customer @param {string} delivery @param {string} newDate @param {string} key */
  const move = (customer, delivery, newDate, key) => {
    const found = deliveriesOf(customer).get(delivery);
    return found && once({ system: 'deliveries', does: `move ${delivery} to ${newDate}`, customer, key }, () => {
      found.expectedDate = newDate;
      return { status: 'moved', expectedDate: newDate, reference: `MV-${changes.length + 1}` };
    });
  };
  return { changes, arrivals, deliveriesOf, call, move };
}

/** The systems, below `/systems/`. A path that is none of theirs has no answer. */
export function createDemoSystems() {
  const { changes, arrivals, deliveriesOf, call, move } = createState();
  /** @param {any} message @returns {Reply} */
  const speak = ({ id, method, params = {} }) => {
    if (id === undefined) return { status: 202, type: 'application/json', text: '' };
    /** @param {unknown} result */
    const answer = (result) => json(200, { jsonrpc: '2.0', id, result });
    if (method === 'initialize') return answer({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'demo-points', version: '1' } });
    if (method === 'tools/list') return answer({ tools: TOOLS });
    if (method === 'tools/call') return answer(call(String(params.name), params.arguments ?? {}));
    return json(200, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  };

  return Object.freeze({
    /** Every change one of the systems carried out. */
    changes: () => [...changes],
    /** Every request for a change that reached one of them. */
    arrivals: () => [...arrivals],
    /** @param {import('node:http').IncomingMessage} request @param {string} base where the systems are, such as `http://localhost:8090` @returns {Promise<Reply | undefined>} */
    async answer(request, base) {
      const { pathname } = new URL(request.url ?? '/', base);
      const [root, system, ...rest] = pathname.slice(1).split('/').map(decodeURIComponent);
      const at = request.method;
      if (root !== 'systems') return undefined;
      if (at === 'GET' && system === 'changes') return json(200, { changes, arrivals });
      if (system === 'points') return at === 'POST' ? speak(await bodyOf(request)) : { status: at === 'DELETE' ? 200 : 405, type: 'application/json', text: '' };
      if (system !== 'deliveries') return json(404, {});
      const [what = '', customer = '', list, delivery = '', verb] = rest;
      if (at === 'GET' && what === 'openapi.json') return json(200, deliveriesDocument(`${base}/systems/deliveries`));
      if (at === 'GET' && what === 'service-points') return json(200, { points: [{ title: 'Harbour street', open: '09:00-18:00' }, { title: 'Old market', open: '10:00-20:00' }] });
      if (what !== 'customers' || customer === '' || list !== 'deliveries') return json(404, {});
      if (at === 'GET' && delivery === '') return json(200, { deliveries: [...deliveriesOf(customer).values()] });
      if (at !== 'POST' || verb !== 'move') return json(404, {});
      const { newDate } = await bodyOf(request);
      const moved = move(customer, delivery, String(newDate), String(request.headers['idempotency-key'] ?? ''));
      return moved ? json(200, moved) : json(404, {});
    },
  });
}
