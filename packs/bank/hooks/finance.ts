/**
 * The finance catalogue: what an instalment is, whether a request looks affordable, and which
 * product fits what a customer wants. Everything is an indication worked out from
 * `data/finance-products.json`; nothing here decides about anybody's application.
 */
import type { JsonObject, JsonValue } from '@ameen/kernel';
import type { PackHook } from '@ameen/packs';
import { check, matcher, numberOf, positive, rows, table, textOf, type Tables, type Text } from './tables.js';

type Kind = 'home' | 'auto' | 'personal';
interface Product {
  readonly code: string;
  readonly kind: Kind;
  readonly name: string;
  readonly structure: string;
  readonly ratePct: number;
  readonly usedRatePct?: number;
  readonly maxAmount: { readonly citizen: number; readonly resident: number };
  readonly maxYears: number;
  readonly minIncome: number;
  readonly downPaymentPct: number;
  readonly documents: readonly string[];
  readonly highlights: readonly string[];
  readonly match: readonly string[];
}
interface Vehicle {
  readonly label: string;
  readonly match: readonly string[];
  readonly price: number;
}
interface Catalogue {
  readonly products: ReadonlyMap<Kind, Product>;
  readonly currency: string;
  readonly disclaimer: Text;
  /** The largest share of an income that may go into instalments. */
  readonly incomeShare: number;
  readonly kindOf: (text: string) => Kind | undefined;
  readonly vehicleOf: (text: string) => Vehicle | undefined;
  readonly wantsProcess: (text: string) => boolean;
}

/** The instalment of a finance with a fixed rate, in whole units of the currency. */
export function monthlyInstalment(amount: number, ratePct: number, years: number): number {
  const months = Math.max(1, Math.round(years * 12));
  const rate = ratePct / 100 / 12;
  if (amount <= 0) return 0;
  if (rate <= 0) return Math.round(amount / months);
  const growth = (1 + rate) ** months;
  return Math.round((amount * rate * growth) / (growth - 1));
}

export function readCatalogue(tables: Tables): Catalogue {
  const data = table(tables, 'finance-products');
  const products = new Map<Kind, Product>();
  const kinds: { kind: Kind; hit: (text: string) => boolean }[] = [];
  for (const product of rows<Product>(data['products'], 'finance-products')) {
    for (const [name, value] of Object.entries({ ratePct: product.ratePct, maxYears: product.maxYears, minIncome: product.minIncome, citizen: product.maxAmount.citizen, resident: product.maxAmount.resident })) positive(value, `${product.code} ${name}`);
    check(product.downPaymentPct >= 0 && product.downPaymentPct < 100, `${product.code} has no usable down payment`);
    check(!products.has(product.kind), `${product.kind} is there twice`);
    products.set(product.kind, product);
    kinds.push({ kind: product.kind, hit: matcher(product.match, product.code) });
  }
  check(['home', 'auto', 'personal'].every((kind) => products.has(kind as Kind)), 'a kind of finance is missing');
  const vehicles = rows<Vehicle>(data['vehicles'], 'vehicles').map((vehicle) => ({ vehicle, price: positive(vehicle.price, vehicle.label), hit: matcher(vehicle.match, vehicle.label) }));
  const share = positive(data['incomeShare'], 'incomeShare');
  check(share <= 1, 'incomeShare is above 1');
  return {
    products, currency: String(data['currency']), disclaimer: data['disclaimer'] as Text, incomeShare: share,
    kindOf: (text) => kinds.find(({ hit }) => hit(text))?.kind,
    vehicleOf: (text) => vehicles.find(({ hit }) => hit(text))?.vehicle,
    wantsProcess: matcher(['\\b(process|steps?|documents?|apply|application)\\b', 'المستندات|الخطوات|التقديم'], 'process'),
  };
}

const productOf = (catalogue: Catalogue, kind: Kind): Product => catalogue.products.get(kind) as Product;
const yearsOf = (product: Product, args: JsonObject): number => Math.min(numberOf(args, 'years') ?? product.maxYears, product.maxYears);
/** Without the residency, the smaller of the two limits. */
const limitOf = (product: Product, args: JsonObject): number => (args['residency'] === 'citizen' ? product.maxAmount.citizen : args['residency'] === 'resident' ? product.maxAmount.resident : Math.min(product.maxAmount.citizen, product.maxAmount.resident));

const card = (product: Product): JsonObject => ({
  code: product.code, name: product.name, kind: product.kind, structure: product.structure, fromRatePct: product.ratePct,
  maxYears: product.maxYears, minIncome: product.minIncome, highlights: product.highlights as JsonValue,
});

interface Figures {
  readonly amount: number;
  readonly years: number;
  readonly monthly: number;
  readonly neededIncome: number;
  readonly withinLimit: boolean;
}

function figuresOf(catalogue: Catalogue, product: Product, amount: number, args: JsonObject, ratePct = product.ratePct): Figures {
  const years = yearsOf(product, args);
  const monthly = monthlyInstalment(amount, ratePct, years);
  const forShare = Math.ceil(monthly / catalogue.incomeShare / 100) * 100;
  return { amount, years, monthly, neededIncome: Math.max(product.minIncome, forShare), withinLimit: amount <= limitOf(product, args) };
}

const instalment = (catalogue: Catalogue, kind: Kind): PackHook => async (_scope, { args }) => {
  const product = productOf(catalogue, kind);
  const ratePct = args['used'] === true ? (product.usedRatePct ?? product.ratePct) : product.ratePct;
  const { amount, years, monthly, withinLimit } = figuresOf(catalogue, product, numberOf(args, 'amount') ?? 0, args, ratePct);
  return { status: 'indication', product: product.code, amount, years, ratePct, monthly, currency: catalogue.currency, withinLimit, disclaimer: catalogue.disclaimer };
};

const eligibility = (catalogue: Catalogue): PackHook => async (_scope, { args }) => {
  const product = productOf(catalogue, args['product'] as Kind);
  const income = numberOf(args, 'monthlyIncome') ?? 0;
  const amount = numberOf(args, 'amount');
  const base = { product: product.code, currency: catalogue.currency, documents: product.documents as JsonValue, disclaimer: catalogue.disclaimer };
  if (amount === undefined) return { ...base, status: income >= product.minIncome ? 'looks_possible' : 'needs_review', neededIncome: product.minIncome };
  const { monthly, neededIncome, years, withinLimit } = figuresOf(catalogue, product, amount, args);
  return { ...base, status: income >= neededIncome && withinLimit ? 'looks_possible' : 'needs_review', amount, years, monthly, neededIncome, withinLimit };
};

const advice = (catalogue: Catalogue): PackHook => async (_scope, { args }) => {
  const need = textOf(args, 'need');
  const vehicle = catalogue.vehicleOf(need);
  const kind = vehicle ? 'auto' : catalogue.kindOf(need);
  const base = { currency: catalogue.currency, disclaimer: catalogue.disclaimer };
  if (!kind) return { ...base, status: 'needs_answer', nextQuestion: { en: 'Is this for a home, a car or personal needs?', ar: 'هل التمويل لمنزل أم لسيارة أم لاحتياجات شخصية؟' }, products: [...catalogue.products.values()].map(card) };
  const product = productOf(catalogue, kind);
  const given = numberOf(args, 'amount');
  const price = vehicle ? (given ?? vehicle.price) : undefined;
  const amount = price === undefined ? given : Math.round(price * (1 - product.downPaymentPct / 100));
  const income = numberOf(args, 'monthlyIncome');
  const figures = amount === undefined ? undefined : figuresOf(catalogue, product, amount, args);
  return {
    ...base, status: 'advice', products: [card(product)], documents: product.documents as JsonValue,
    ...(vehicle ? { item: vehicle.label, price: price as number, downPaymentPct: product.downPaymentPct } : {}),
    ...(figures ? { amount: figures.amount, years: figures.years, monthly: figures.monthly, neededIncome: figures.neededIncome, withinLimit: figures.withinLimit } : {}),
    ...(figures && income !== undefined ? { looksPossible: income >= figures.neededIncome && figures.withinLimit } : {}),
    ...(catalogue.wantsProcess(need) ? { steps: ['Check whether it looks affordable', 'Collect the documents', 'Apply in the app or at a branch', 'Review by the bank', 'Contract, with every cost shown, then payment'] } : {}),
  };
};

const products = (catalogue: Catalogue, only?: Kind): PackHook => async (_scope, { args }) => {
  const kind = only ?? (args['product'] as Kind | undefined);
  const list = [...catalogue.products.values()].filter((product) => kind === undefined || product.kind === kind);
  return { currency: catalogue.currency, products: list.map(card), disclaimer: catalogue.disclaimer };
};

export function financeHooks(tables: Tables): Readonly<Record<string, PackHook>> {
  const catalogue = readCatalogue(tables);
  return {
    'home-instalment': instalment(catalogue, 'home'), 'auto-instalment': instalment(catalogue, 'auto'),
    eligibility: eligibility(catalogue), 'finance-advice': advice(catalogue),
    'finance-products': products(catalogue), 'auto-products': products(catalogue, 'auto'),
  };
}
