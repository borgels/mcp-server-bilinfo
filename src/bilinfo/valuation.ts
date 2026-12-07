/**
 * Bilinfo Vehicle Valuation API (developer.bilinfo.net, API "Vehicle Valuation Api", path vehiclevaluationapiqa in
 * QA): what a car is worth, from Bilinfo's own data on cars for sale. The second version of the request gives the
 * price a dealer would advertise the car at, the price a dealer would pay for it (trade-in), and the cars for sale
 * that are most like it.
 *
 * The request takes the car's variant in Bilinfo's model catalog, its mileage and its first registration. The tool
 * also takes a registration number or VIN: the variant and the first registration are then looked up in the model
 * catalog first (models.ts). When the number fits more than one variant, the variants are given back to choose from,
 * and nothing is valued.
 *
 * A valuation changes nothing in Bilinfo. Its answer is passed on with our own names for the fields and not kept.
 */
import type { ApiTarget, UpstreamClient } from './client.js';
import { DRILL_DOWN_BY_NUMBER_PATH, MODELS_DRILL_DOWN } from './models.js';

/** The Vehicle Valuation API's scope (developer portal, the operation's "Authorization scope"). */
export const VALUATION_READ: ApiTarget = { service: 'valuation', scope: 'https://bin-vehicle-valuation.ecgh.dk/auth/public/read' };

/** Path of the valuation request, relative to the Vehicle Valuation API's base URL (version 2). */
export const VALUATION_PATH = '/api/valuationv2';

/** Most similar cars passed on. */
export const MAX_SIMILAR_CARS = 20;

/** In Danish: the person who asked reads them. */
export const NOTHING_TO_VALUE = 'Angiv bilens nummerplade eller stelnummer, eller dens variantId fra modelkataloget.';
export const NOT_IN_CATALOG =
  'Bilinfos modelkatalog kender ikke en bil med den nummerplade eller det stelnummer. Slå modellen op på mærke, model og årgang, og brug variantId derfra.';
export const VALUATION_UNREADABLE = 'Bilinfo svarede i en form, der ikke kan læses som en vurdering.';
export const CHOOSE_VARIANT =
  'Nummeret passer på flere varianter i Bilinfos modelkatalog. Vælg den rigtige, og spørg igen med dens variantId.';
export const NO_VALUATION = 'Bilinfo har ikke nok sammenlignelige biler til at vurdere denne bil.';

export interface ValueCarInput {
  number?: string;
  variantId?: string;
  mileage: number;
  firstRegistrationDate?: string;
  vanIsVatFree?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** The calendar date of an ISO date-time from Bilinfo, or undefined. */
function dateOf(value: unknown): string | undefined {
  const match = typeof value === 'string' ? /^(\d{4}-\d{2}-\d{2})/.exec(value) : null;
  return match?.[1];
}

/** A variant as the model catalog gives it, with only the fields a person chooses by. */
function variantChoice(variant: Record<string, unknown>) {
  return {
    variantId: str(variant.id),
    text: str(variant.text),
    horsePower: num(variant.effect),
    gearType: str(variant.gearType),
    priceFromNew: num(variant.priceFromNew),
  };
}

/** The variant and first registration of a car with this registration number or VIN, from the model catalog. */
async function lookUp(client: UpstreamClient, number: string) {
  const answer = await client.get<unknown>(DRILL_DOWN_BY_NUMBER_PATH, { number }, MODELS_DRILL_DOWN);
  if (!isRecord(answer)) throw new Error(VALUATION_UNREADABLE);
  const variants = (Array.isArray(answer.variants) ? answer.variants : []).filter(isRecord).filter(variant => str(variant.id));
  const details = isRecord(answer.vehicleDetails) ? answer.vehicleDetails : {};
  return { variants, firstRegistrationDate: dateOf(details.firstRegistrationDate), vehicleText: str(details.variantText) };
}

/** Value a car: the advertising price, the trade-in price and the similar cars Bilinfo bases it on. */
export async function valueCar(client: UpstreamClient, input: ValueCarInput) {
  let variantId = input.variantId;
  let variantText: string | undefined;
  let firstRegistrationDate = input.firstRegistrationDate;

  if (input.number !== undefined && (variantId === undefined || firstRegistrationDate === undefined)) {
    const found = await lookUp(client, input.number);
    firstRegistrationDate ??= found.firstRegistrationDate;
    if (variantId === undefined) {
      if (found.variants.length === 0) throw new Error(NOT_IN_CATALOG);
      if (found.variants.length > 1) {
        // Nothing is valued: a valuation of the wrong variant would be a wrong price.
        return {
          valued: false,
          note: CHOOSE_VARIANT,
          ...(found.vehicleText ? { registeredAs: found.vehicleText } : {}),
          ...(firstRegistrationDate ? { firstRegistrationDate } : {}),
          variants: found.variants.map(variantChoice),
        };
      }
      const [only] = found.variants;
      variantId = str(only!.id);
      variantText = str(only!.text);
    }
  }
  if (variantId === undefined) throw new Error(NOTHING_TO_VALUE);

  const answer = await client.get<unknown>(
    VALUATION_PATH,
    {
      ModelCatalogId: variantId,
      Mileage: input.mileage,
      FirstRegistrationDate: firstRegistrationDate ? `${firstRegistrationDate}T00:00:00Z` : undefined,
      VanIsVatFree: input.vanIsVatFree,
    },
    VALUATION_READ,
  );
  if (!isRecord(answer)) throw new Error(VALUATION_UNREADABLE);
  const price = num(answer.price);
  const tradeIn = num(answer.tradeInCarPrice);
  const similar = (Array.isArray(answer.similarCars) ? answer.similarCars : []).filter(isRecord);
  const base = {
    variantId,
    ...(variantText ? { variant: variantText } : {}),
    mileage: input.mileage,
    ...(firstRegistrationDate ? { firstRegistrationDate } : {}),
  };
  if (price === undefined || price <= 0) {
    return { valued: false, note: NO_VALUATION, ...base };
  }
  return {
    valued: true,
    ...base,
    /** What a dealer would advertise the car at, in kroner. */
    advertisingPrice: price,
    /** What a dealer would pay for the car, in kroner. */
    ...(tradeIn !== undefined && tradeIn > 0 ? { tradeInPrice: tradeIn } : {}),
    similarCarCount: similar.length,
    similarCars: similar.slice(0, MAX_SIMILAR_CARS).map(car => ({
      make: str(car.make),
      model: str(car.model),
      variant: str(car.variant),
      horsePower: num(car.effectInHp),
      mileage: num(car.mileage),
      firstRegistrationDate: dateOf(car.firstRegistrationDate),
      fuel: str(car.fuelType),
      price: num(car.price),
      equipment: str(car.extraEquipmentText),
    })),
  };
}
