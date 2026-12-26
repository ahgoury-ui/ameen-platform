/** What the names of a foreign document are taken for. The harmless side has the burden: a name nobody knows is suspected. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proposalFor, proposedFor } from '../src/connect/classify.js';
import { summaryOf } from '../src/connect/summary.js';
import { vocabularyOf } from '../src/connect/names.js';
import { EMPTY, PLACE, codesOf, compiled, draftOf, operationOf, packWith, settled, type Shape } from './connect-kit.js';

const TEXT = { type: 'string' };
const PLAIN = packWith();
const CARE = packWith({ fieldWords: { customer: ['patient', 'mrn'], number: ['iban', 'policy'] } });
const usesOf = (shape: Shape, pack = PLAIN): Record<string, string> => Object.fromEntries(Object.entries(proposalFor(operationOf(shape), PLACE, vocabularyOf(pack)).inputs).map(([at, { use }]) => [at, use]));

test('who the customer is is seen in the whole name and in what stands around it', () => {
  const cases: [Shape, string][] = [
    [{ path: '/customers/{id}' }, '/path/id'], [{ path: '/v1/members/{ref}/visits' }, '/path/ref'], [{ path: '/customers/{x}/orders' }, '/path/x'], [{ path: '/users/{username}' }, '/path/username'],
    [{ query: { customerid: TEXT } }, '/query/customerid'], [{ query: { USERID: TEXT } }, '/query/USERID'], [{ query: { custId: TEXT } }, '/query/custId'], [{ query: { cust_no: TEXT } }, '/query/cust_no'],
    [{ query: { customerAccountNumber: TEXT } }, '/query/customerAccountNumber'], [{ query: { clientAccount: TEXT } }, '/query/clientAccount'], [{ query: { customer_identifier: TEXT } }, '/query/customer_identifier'], [{ query: { customerUuid: TEXT } }, '/query/customerUuid'],
    [{ method: 'post', body: { customer: { type: 'object', required: ['id'], properties: { id: TEXT } } } }, '/body/customer/id'],
  ];
  for (const [shape, at] of cases) {
    const operation = operationOf(shape);
    assert.equal(usesOf(shape)[at], 'customer', `${at} in ${shape.path ?? ''}`);
    const asked = settled(operation, PLAIN, (c) => Object.assign(c.inputs[at], { use: 'ask', name: 'who', prompts: { en: 'Who?' } }));
    assert.ok(codesOf(compiled(draftOf([operation], { [operation.name]: asked }), PLAIN)).includes('customer_is_asked'), `${at} cannot be asked for`);
  }
  // What only stands below the customer is not the customer.
  assert.deepEqual(usesOf({ path: '/customers/{id}/orders/{orderId}' }), { '/path/id': 'customer', '/path/orderId': 'ask' });
});

test('a pack brings the words of its industry, and without them the same name is still shown to who approves', () => {
  for (const name of ['patientId', 'mrn']) {
    const operation = operationOf({ query: { [name]: TEXT } });
    assert.deepEqual([usesOf({ query: { [name]: TEXT } }, CARE), usesOf({ query: { [name]: TEXT } })], [{ [`/query/${name}`]: 'customer' }, { [`/query/${name}`]: 'ask' }]);
    const [action] = actionsOf(operation, PLAIN);
    assert.deepEqual([action.asksFor[0].couldName, action.departures.some(({ code }: any) => code === 'asked_for_a_reference')], ['something', true]);
  }
});

const actionsOf = (operation: ReturnType<typeof operationOf>, pack = PLAIN, change?: Parameters<typeof settled>[2]): any => {
  const draft = draftOf([operation], { [operation.name]: settled(operation, pack, change) });
  return (summaryOf({ draft, compiled: compiled(draft, pack), state: EMPTY, pack, moves: [] }) as any).actions;
};

test('an operation that asks for a second person is not merely for who signed in', () => {
  for (const name of ['accountId', 'account_number', 'msisdn', 'nationalId', 'emiratesId', 'policyNumber', 'iban', 'cardNumber']) {
    // Alone it stands for the customer: the import binds it.
    assert.equal(usesOf({ query: { [name]: TEXT } }, CARE)[`/query/${name}`], 'customer', name);
    const both = operationOf({ query: { customerId: TEXT, [name]: TEXT } });
    const [action] = actionsOf(both, CARE);
    assert.equal(action.customerFrom, 'sign-in-and-asked', name);
    assert.deepEqual([action.asksFor.map((one: any) => [one.field, one.couldName]), action.departures], [[[`/query/${name}`, 'person']], [{ code: 'asked_for_a_person', field: `/query/${name}` }]], name);
  }
  assert.equal(actionsOf(operationOf({ query: { customerId: TEXT, page: { type: 'integer' } } }))[0].customerFrom, 'sign-in');
});

test('of an answer only a short closed list is harmless; numbers of accounts are masked, and what opens something stays out', () => {
  const words = vocabularyOf(CARE);
  const say = (name: string): [string, boolean] => (({ use, personal }) => [use, personal] as [string, boolean])(proposedFor(`/${name}`, words));
  for (const name of ['status', 'quantity', 'currency', 'createdAt']) assert.deepEqual(say(name), ['show', false], name);
  for (const name of 'salaryAmount loanAmount creditScore riskRating hivStatus maritalStatus transactionDescription message title description total balance orderStatus whateverThisIs'.split(' ')) assert.deepEqual(say(name), ['show', true], name);
  for (const name of 'iban pan cardPan bankAccount acctNo account_number cardNo cc_number policyNumber msisdn emiratesId userEmail contactNo phNo mob_no nid tin'.split(' ')) assert.deepEqual(say(name), ['mask', true], name);
  for (const name of 'securityCode accessCode verificationCode doorCode otpCode resetLink paymentLink magicLink downloadUrl sessionToken pinCode diagnosisCode'.split(' ')) assert.deepEqual(say(name), ['leave_out', true], name);
  // The same by what stands above it.
  for (const at of ['/reset/link', '/token/value', '/door/code']) assert.equal(proposedFor(at).use, 'leave_out', at);
  assert.deepEqual([proposedFor('/diagnosis/status').personal, proposedFor('/data/items/*/status').personal], [true, false]);
});

test('showing what the import would have masked or left out is named to who approves', () => {
  const [action] = actionsOf(operationOf({ query: { customerId: TEXT }, answer: { cardNumber: TEXT, trackingLink: TEXT, status: TEXT } }), PLAIN, (c) => {
    for (const one of Object.values(c.results) as any[]) Object.assign(one, { use: 'show', personal: false });
  });
  assert.deepEqual(action.departures, [{ code: 'shown_unmasked', field: '/cardNumber' }, { code: 'called_plain', field: '/cardNumber' }, { code: 'shown_may_open', field: '/trackingLink' }, { code: 'called_plain', field: '/trackingLink' }]);
});
