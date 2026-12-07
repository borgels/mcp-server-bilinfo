/**
 * The pictures of a car for sale, as pictures an AI app can show and look at.
 *
 * The Listing API gives each listing the addresses of its pictures on Bilinfo's picture host
 * (billeder.bilinfo.net), in the largest size, with the size in the query (`class=S1600X1600`). Bilinfo's
 * documentation lists the other sizes the host serves; the same address with another class gives one of them.
 *
 * The pictures are read from the picture host without any credential (client.fetchPicture: only that host, no
 * redirect, a size and a time limit) and handed on as image content. Nothing is kept: the bytes live for the one call.
 * A picture that cannot be read is left out with a fixed reason; the others are still shown.
 *
 * Video and 360-degree pictures, when a listing has them, are given as addresses only: they need a player.
 */
import { Buffer } from 'node:buffer';
import { PictureError, type PictureFailure, type UpstreamClient } from './client.js';
import { findVehicle, toRow, type RawVehicle } from './vehicles.js';

/** The sizes the tool offers, in pixels, from the sizes Bilinfo's documentation lists (64 to 1600). */
export const PICTURE_SIZES = { small: 400, medium: 640, large: 1200 } as const;
export type PictureSize = keyof typeof PICTURE_SIZES;
export const DEFAULT_PICTURE_SIZE: PictureSize = 'medium';

/** Most pictures shown in one call, and the default. A listing has at most 24. */
export const MAX_SHOWN_PICTURES = 6;
export const DEFAULT_SHOWN_PICTURES = 4;
/** Most picture addresses listed. */
const MAX_LISTED_PICTURES = 24;

/** A picture as MCP image content: base64 data and its type. */
export interface ToolImage {
  type: 'image';
  data: string;
  mimeType: string;
}

/**
 * A tool answer with pictures: the data (redacted and passed on like any answer) and the pictures, which go into the
 * result as image content next to it.
 */
export class AnswerWithImages {
  constructor(
    readonly data: unknown,
    readonly images: readonly ToolImage[],
  ) {}
}

/** The data and the pictures of a tool answer; an answer without pictures has none. */
export function splitAnswer(answer: unknown): { data: unknown; images: readonly ToolImage[] } {
  return answer instanceof AnswerWithImages ? { data: answer.data, images: answer.images } : { data: answer, images: [] };
}

/** In Danish: the person who asked reads it. */
export const NO_PICTURES = 'Bilen har ingen billeder i Bilinfo.';

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function httpsAddress(value: unknown): string | undefined {
  const address = text(value);
  if (address === undefined) return undefined;
  try {
    return new URL(address).protocol === 'https:' ? address : undefined;
  } catch {
    return undefined;
  }
}

/** The address of a picture in another size: the same address with `class=S{px}X{px}`. Other addresses are kept. */
export function sizedPictureUrl(address: string, px: number): string {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return address;
  }
  url.searchParams.set('class', `S${px}X${px}`);
  return url.toString();
}

/**
 * The picture addresses of a listing, in Bilinfo's order, and how many were left out: an address that is not on
 * Bilinfo's picture host (`allowed`, client.isPictureAddress) is neither fetched nor passed on.
 */
export function pictureAddresses(vehicle: RawVehicle, allowed: (address: string) => boolean): { addresses: string[]; leftOut: number } {
  const pictures = Array.isArray(vehicle.Pictures) ? vehicle.Pictures : [];
  const addresses = pictures.map(httpsAddress).filter((address): address is string => address !== undefined && allowed(address));
  return { addresses, leftOut: pictures.length - addresses.length };
}

export interface VehiclePicturesInput {
  vehicleId: string;
  size?: PictureSize;
  /** The first picture to show, from 1. */
  from?: number;
  count?: number;
}

export interface VehiclePictures {
  vehicleId?: string;
  make?: string;
  model?: string;
  variant?: string;
  /** Number of pictures the listing has. */
  pictureCount: number;
  size: PictureSize;
  /** The pictures shown as images in this answer, by their place in the listing (from 1). */
  shown: Array<{ position: number; url: string }>;
  /** Pictures asked for that could not be shown, and why. */
  notShown?: Array<{ position: number; reason: PictureFailure }>;
  /** The addresses of all the listing's pictures on Bilinfo's picture host, in the size asked for. */
  pictures: string[];
  /** Picture addresses in the listing that are not on Bilinfo's picture host: left out, neither fetched nor listed. */
  leftOut?: number;
  /** Address of the listing's video player, when it has one. */
  video?: string;
  /** Address of the listing's 360-degree picture, when it has one (it needs a viewer). */
  picture360?: string;
}

/** The pictures of one listing: some as images, all as addresses. */
export async function vehiclePictures(
  client: UpstreamClient,
  all: readonly RawVehicle[],
  input: VehiclePicturesInput,
  today: string,
): Promise<AnswerWithImages> {
  const vehicle = findVehicle(all, input.vehicleId);
  const row = toRow(vehicle, today);
  const size = input.size ?? DEFAULT_PICTURE_SIZE;
  const px = PICTURE_SIZES[size];
  const listed = pictureAddresses(vehicle, address => client.isPictureAddress(address));
  const addresses = listed.addresses.slice(0, MAX_LISTED_PICTURES).map(address => sizedPictureUrl(address, px));
  const from = input.from ?? 1;
  const wanted = addresses.slice(from - 1, from - 1 + (input.count ?? DEFAULT_SHOWN_PICTURES));

  const read = await Promise.allSettled(wanted.map(address => client.fetchPicture(address)));
  const shown: VehiclePictures['shown'] = [];
  const notShown: NonNullable<VehiclePictures['notShown']> = [];
  const images: ToolImage[] = [];
  read.forEach((outcome, index) => {
    const position = from + index;
    if (outcome.status === 'fulfilled') {
      shown.push({ position, url: wanted[index]! });
      images.push({ type: 'image', data: Buffer.from(outcome.value.bytes).toString('base64'), mimeType: outcome.value.mimeType });
    } else {
      notShown.push({ position, reason: outcome.reason instanceof PictureError ? outcome.reason.reason : 'unavailable' });
    }
  });

  const video = httpsAddress(vehicle.Video);
  const picture360 = httpsAddress(vehicle.Picture360);
  const data: VehiclePictures & { note?: string } = {
    vehicleId: row.vehicleId,
    make: row.make,
    model: row.model,
    variant: row.variant,
    pictureCount: addresses.length,
    size,
    shown,
    ...(notShown.length > 0 ? { notShown } : {}),
    pictures: addresses,
    ...(listed.leftOut > 0 ? { leftOut: listed.leftOut } : {}),
    ...(video ? { video } : {}),
    ...(picture360 ? { picture360 } : {}),
    ...(addresses.length === 0 ? { note: NO_PICTURES } : {}),
  };
  return new AnswerWithImages(data, images);
}
