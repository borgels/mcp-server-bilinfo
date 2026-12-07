// The pictures of a car (read from Bilinfo's picture host and passed on as image content), a car's valuation (the
// Vehicle Valuation API) and the recent changes to the dealer's cars (the Listing API's delta answer). Everything is
// answered by a stand-in: no request leaves the test, and every value is invented.
import { Buffer } from 'node:buffer';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BilinfoClient, isPictureAddress, MAX_PICTURE_BYTES, pictureType } from '../src/bilinfo/client.js';
import { sizedPictureUrl } from '../src/bilinfo/pictures.js';
import { CHOOSE_VARIANT, NO_VALUATION, NOTHING_TO_VALUE, VALUATION_READ } from '../src/bilinfo/valuation.js';
import { recentChanges } from '../src/bilinfo/vehicles.js';
import { createBilinfoGateway } from '../src/gateway.js';
import { createServer } from '../src/server.js';
import {
  BASE,
  carId,
  EXPORT_URL,
  exportBody,
  freezeToday,
  fullOptions,
  gatewayOptions,
  listingId,
  SERVICES,
  stubFetch,
  texts,
  TODAY,
  TOKEN_ROUTE,
  USERNAME,
  vehicle,
  type Stub,
} from './helpers.js';

type Call = [string, RequestInit];

/** The first bytes of a JPEG picture, and some more: enough for the type to be told. */
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

const pictureAddress = (host: string, n: number) => `https://${host}/bilinfo/0c0c0c0c-0000-4000-8000-${String(n).padStart(12, '0')}.jpg`;

/**
 * A fetch stand-in: the export answers with these vehicles, and a picture address answers with what `pictures`
 * gives for it (by the address without its query), else 404.
 */
function upstream(vehicles: Array<Record<string, unknown>>, pictures: Record<string, () => Response>, exportUrl = EXPORT_URL) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    const bare = url.split('?')[0]!;
    if (bare === exportUrl) return Response.json(exportBody(vehicles));
    const picture = pictures[bare];
    return picture ? picture() : new Response('not here', { status: 404 });
  });
}

const jpeg = () => new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } });

async function mcpWith(client: BilinfoClient) {
  const server = createServer({ client });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpClient = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), mcpClient.connect(clientTransport)]);
  return mcpClient;
}

beforeEach(() => freezeToday());
afterEach(() => vi.useRealTimers());

describe('the pictures of a car', () => {
  it('are shown as image content in the size asked for, fetched without any credential', async () => {
    const host = 'billeder.bilinfo.test';
    const car = vehicle(1, {
      Pictures: [1, 2, 3].map(n => `${pictureAddress(host, n)}?class=S1600X1600`),
      PictureCount: '3',
      Video: 'https://player.bilinfo.test/video/1',
    });
    const fetchImpl = upstream([car], {
      [pictureAddress(host, 1)]: jpeg,
      [pictureAddress(host, 2)]: () => new Response(PNG, { headers: { 'content-type': 'image/png' } }),
      [pictureAddress(host, 3)]: jpeg,
    });
    const client = new BilinfoClient({
      username: USERNAME,
      password: 'kode-til-test-4711',
      baseUrl: BASE,
      allowCustomBaseUrl: true,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const mcpClient = await mcpWith(client);
    const result = await mcpClient.callTool({ name: 'bilinfo_vehicle_pictures', arguments: { vehicleId: listingId(1), count: 2 } });
    expect(result.isError).toBeFalsy();

    const content = result.content as Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
    expect(content.map(block => block.type)).toEqual(['text', 'image', 'image', 'text']);
    expect(content[1]).toMatchObject({ mimeType: 'image/jpeg', data: Buffer.from(JPEG).toString('base64') });
    expect(content[2]).toMatchObject({ mimeType: 'image/png' });
    const data = JSON.parse(content[0]!.text!) as Record<string, unknown>;
    expect(data).toMatchObject({ vehicleId: listingId(1), pictureCount: 3, size: 'medium', video: 'https://player.bilinfo.test/video/1' });
    expect(data.shown).toEqual([
      { position: 1, url: `${pictureAddress(host, 1)}?class=S640X640` },
      { position: 2, url: `${pictureAddress(host, 2)}?class=S640X640` },
    ]);
    expect((data.pictures as string[])[2]).toBe(`${pictureAddress(host, 3)}?class=S640X640`);

    const pictureCalls = (fetchImpl.mock.calls as unknown as Call[]).filter(([url]) => url.startsWith(`https://${host}/`));
    expect(pictureCalls).toHaveLength(2);
    for (const [url, init] of pictureCalls) {
      expect(url).toContain('class=S640X640');
      const headers = init.headers as Record<string, string>;
      expect(Object.keys(headers).map(name => name.toLowerCase())).not.toContain('authorization');
      expect(Object.keys(headers).map(name => name.toLowerCase())).not.toContain('ocp-apim-subscription-key');
      expect(init.redirect).toBe('manual');
      expect(init.method).toBe('GET');
    }
  });

  it('are read only from Bilinfo, and one that cannot be shown is left out with our own reason', async () => {
    // A client on Bilinfo's real addresses, with no other hosts allowed: the stand-in answers in their place.
    const exportUrl = 'https://gw.bilinfo.net/listingapi/api/export';
    const bilinfo = 'billeder.bilinfo.net';
    const car = vehicle(1, {
      Pictures: [
        'https://elsewhere.example/stolen.jpg',
        pictureAddress(bilinfo, 2),
        'https://billeder.bilinfo.net.evil.example/bilinfo/a.jpg',
        pictureAddress(bilinfo, 3),
        'https://user@billeder.bilinfo.net/bilinfo/b.jpg',
        pictureAddress(bilinfo, 4),
        'https://cdn.bilinfo.net/bilinfo/c.jpg',
        pictureAddress(bilinfo, 5),
        'http://billeder.bilinfo.net/bilinfo/plain.jpg',
        'https://billeder.bilinfo.net:8443/bilinfo/d.jpg',
      ],
    });
    const fetchImpl = upstream(
      [car],
      {
        [pictureAddress(bilinfo, 2)]: jpeg,
        [pictureAddress(bilinfo, 3)]: () => new Response('<html>Maintenance 00000009</html>', { headers: { 'content-type': 'image/jpeg' } }),
        [pictureAddress(bilinfo, 4)]: () => new Response(new Uint8Array(MAX_PICTURE_BYTES + 10).fill(0xff)),
        [pictureAddress(bilinfo, 5)]: () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/x.jpg' } }),
      },
      exportUrl,
    );
    const gw = createBilinfoGateway({
      username: USERNAME,
      password: 'kode-til-test-4711',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      policy: {},
    });
    const result = await gw.callTool('vehicle_pictures', { vehicleId: listingId(1), from: 1, count: 6, size: 'small' });
    expect(result.isError, texts(result).join(' ')).toBeUndefined();
    const data = result.structuredContent as { shown: unknown[]; notShown: unknown[]; pictures: string[]; leftOut: number };
    expect(data.shown).toEqual([{ position: 1, url: `${pictureAddress(bilinfo, 2)}?class=S400X400` }]);
    expect(data.notShown).toEqual([
      { position: 2, reason: 'not_a_picture' },
      { position: 3, reason: 'too_large' },
      { position: 4, reason: 'unavailable' },
    ]);
    // Only the addresses on Bilinfo's picture host are listed; the six others are left out, not passed on.
    expect(data.pictures).toEqual([2, 3, 4, 5].map(n => `${pictureAddress(bilinfo, n)}?class=S400X400`));
    expect(data.leftOut).toBe(6);
    for (const absent of ['elsewhere.example', 'evil.example', 'user@', 'cdn.bilinfo.net', 'plain.jpg', '8443']) {
      expect(JSON.stringify(result), absent).not.toContain(absent);
    }
    // The text of the answer holds the data, never a picture; the pictures come apart, as image content.
    expect(result.content).toHaveLength(1);
    expect(result.images).toEqual([{ type: 'image', data: Buffer.from(JPEG).toString('base64'), mimeType: 'image/jpeg' }]);
    expect(JSON.stringify(result)).not.toContain('Maintenance');
    // Nothing was asked of another host, and no redirect was followed.
    const hosts = (fetchImpl.mock.calls as unknown as Call[]).map(([url]) => new URL(url).host);
    expect(new Set(hosts)).toEqual(new Set(['gw.bilinfo.net', bilinfo]));
  });

  it('are fetched only from the exact picture host, over https, without a user name', async () => {
    for (const address of [
      'https://billeder.bilinfo.net/bilinfo/a.jpg',
      'https://BILLEDER.bilinfo.net/bilinfo/a.jpg?class=S640X640',
    ]) {
      expect(isPictureAddress(address), address).toBe(true);
    }
    for (const address of [
      'https://billeder.bilinfo.net.evil.com/bilinfo/a.jpg',
      'https://evil.com/billeder.bilinfo.net/a.jpg',
      'https://user@billeder.bilinfo.net/bilinfo/a.jpg',
      'https://user:pw@billeder.bilinfo.net/bilinfo/a.jpg',
      'https://cdn.bilinfo.net/bilinfo/a.jpg',
      'https://bilinfo.net/bilinfo/a.jpg',
      'https://x.billeder.bilinfo.net/bilinfo/a.jpg',
      'http://billeder.bilinfo.net/bilinfo/a.jpg',
      'https://billeder.bilinfo.net:8443/bilinfo/a.jpg',
      'ftp://billeder.bilinfo.net/bilinfo/a.jpg',
      'not an address',
    ]) {
      expect(isPictureAddress(address), address).toBe(false);
    }

    // Asked directly, the client refuses such an address without sending anything.
    const fetchImpl = vi.fn();
    const client = new BilinfoClient({ username: USERNAME, password: 'kode-til-test-4711', fetchImpl: fetchImpl as unknown as typeof fetch });
    for (const address of ['https://billeder.bilinfo.net.evil.com/a.jpg', 'https://user@billeder.bilinfo.net/a.jpg', 'https://cdn.bilinfo.net/a.jpg', 'http://billeder.bilinfo.net/a.jpg']) {
      await expect(client.fetchPicture(address)).rejects.toMatchObject({ reason: 'not_on_bilinfo' });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('says so when a car has no pictures, and that a car that is not there is not there', async () => {
    const fetchImpl = upstream([vehicle(1, { Pictures: [], PictureCount: '0' })], {});
    const gw = createBilinfoGateway(gatewayOptions({ fetchImpl: fetchImpl as unknown as typeof fetch }));
    const none = await gw.callTool('vehicle_pictures', { vehicleId: listingId(1) });
    expect(none.structuredContent).toMatchObject({ pictureCount: 0, shown: [], note: 'Bilen har ingen billeder i Bilinfo.' });
    expect(none.images).toBeUndefined();
    const missing = await gw.callTool('vehicle_pictures', { vehicleId: listingId(2) });
    expect(missing.isError).toBe(true);
    expect(texts(missing).join(' ')).toContain('Bilen findes ikke blandt bilerne til salg');
  });

  it('are told by their first bytes, and sized by the class in their address', () => {
    expect(pictureType(JPEG)).toBe('image/jpeg');
    expect(pictureType(PNG)).toBe('image/png');
    expect(pictureType(new TextEncoder().encode('GIF89a......'))).toBe('image/gif');
    expect(pictureType(new TextEncoder().encode('RIFF\u0000\u0000\u0000\u0000WEBPVP8 '))).toBe('image/webp');
    expect(pictureType(new TextEncoder().encode('<html>'))).toBeUndefined();
    expect(sizedPictureUrl('https://billeder.bilinfo.net/bilinfo/a.jpg?class=S1600X1600', 640)).toBe(
      'https://billeder.bilinfo.net/bilinfo/a.jpg?class=S640X640',
    );
    expect(sizedPictureUrl('https://billeder.bilinfo.net/bilinfo/a.jpg', 400)).toBe('https://billeder.bilinfo.net/bilinfo/a.jpg?class=S400X400');
  });
});

const VARIANT = '0a0a0a0a-1111-4222-8333-444444444444';
const OTHER_VARIANT = '0a0a0a0a-1111-4222-8333-555555555555';
const BY_NUMBER_URL = `${SERVICES.models}/api/drill-down-by-reg-vin-number`;
const VALUATION_URL = `${SERVICES.valuation}/api/valuationv2`;

function valuationGateway(routes: Record<string, Stub>) {
  const fetchImpl = stubFetch({ ...TOKEN_ROUTE, ...routes });
  const gw = createBilinfoGateway(fullOptions({ fetchImpl: fetchImpl as unknown as typeof fetch, maxAttempts: 1 }));
  const calls = () => (fetchImpl.mock.calls as unknown as Call[]).filter(([url]) => url !== SERVICES.token);
  const scopes = () =>
    (fetchImpl.mock.calls as unknown as Call[])
      .filter(([url]) => url === SERVICES.token)
      .map(([, init]) => new URLSearchParams(String(init.body)).get('scope'));
  return { gw, calls, scopes };
}

const VALUATION = {
  price: 164900,
  tradeInCarPrice: 131000,
  similarCars: [
    { make: 'Skoda', model: 'Octavia', variant: '1,5 TSi 150 Style Combi DSG', effectInHp: 150, mileage: 81000, firstRegistrationDate: '2019-06-01T00:00:00', fuelType: 'Benzin', price: 169900, extraEquipmentText: 'træk' },
  ],
};

describe('the valuation of a car', () => {
  it('looks the number up in the model catalog, then values the variant with its first registration', async () => {
    const { gw, calls, scopes } = valuationGateway({
      [`GET ${BY_NUMBER_URL}`]: {
        body: {
          variants: [{ id: VARIANT, text: '1,5 TSi 150 Style Combi DSG', effect: 150 }],
          vehicleDetails: { firstRegistrationDate: '2019-05-01T00:00:00', variantText: 'Octavia 1,5 TSi' },
        },
      },
      [`GET ${VALUATION_URL}`]: { body: VALUATION },
    });
    const result = await gw.callTool('value_car', { number: 'AB12345', mileage: 87000 });
    expect(result.isError, texts(result).join(' ')).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      valued: true,
      variantId: VARIANT,
      variant: '1,5 TSi 150 Style Combi DSG',
      mileage: 87000,
      firstRegistrationDate: '2019-05-01',
      advertisingPrice: 164900,
      tradeInPrice: 131000,
      similarCarCount: 1,
      similarCars: [{ make: 'Skoda', horsePower: 150, mileage: 81000, firstRegistrationDate: '2019-06-01', price: 169900, equipment: 'træk' }],
    });
    const [lookup, valuation] = calls();
    expect(new URL(lookup![0]).searchParams.get('number')).toBe('AB12345');
    expect(Object.fromEntries(new URL(valuation![0]).searchParams)).toEqual({
      ModelCatalogId: VARIANT,
      Mileage: '87000',
      FirstRegistrationDate: '2019-05-01T00:00:00Z',
    });
    expect(scopes()).toContain(VALUATION_READ.scope);
    expect(valuation![1].method).toBe('GET');
  });

  it('gives the variants back to choose from when the number fits more than one, and values nothing', async () => {
    const { gw, calls } = valuationGateway({
      [`GET ${BY_NUMBER_URL}`]: { body: { variants: [{ id: VARIANT, text: 'Style' }, { id: OTHER_VARIANT, text: 'Ambition' }] } },
    });
    const result = await gw.callTool('value_car', { number: 'AB12345', mileage: 87000 });
    expect(result.structuredContent).toMatchObject({
      valued: false,
      note: CHOOSE_VARIANT,
      variants: [{ variantId: VARIANT, text: 'Style' }, { variantId: OTHER_VARIANT, text: 'Ambition' }],
    });
    expect(calls()).toHaveLength(1);
  });

  it('values a variant directly, and says so when Bilinfo has no price for it', async () => {
    const { gw, calls } = valuationGateway({ [`GET ${VALUATION_URL}`]: { body: { price: 0, similarCars: [] } } });
    const result = await gw.callTool('value_car', { variantId: VARIANT, mileage: 210000, vanIsVatFree: true });
    expect(result.structuredContent).toMatchObject({ valued: false, note: NO_VALUATION, variantId: VARIANT });
    expect(calls()).toHaveLength(1);
    expect(new URL(calls()[0]![0]).searchParams.get('VanIsVatFree')).toBe('true');
  });

  it('takes a number of letters and digits only, and sends nothing for any other', async () => {
    const { gw, calls } = valuationGateway({
      [`GET ${BY_NUMBER_URL}`]: { body: { variants: [{ id: VARIANT }] } },
      [`GET ${VALUATION_URL}`]: { body: VALUATION },
    });
    for (const number of ['AB 12 345', 'WVWZZZ1KZ6W000001', 'ÆØÅ 1', 'CD-12345']) {
      const ok = await gw.callTool('value_car', { number, mileage: 1000 });
      expect(ok.isError, number).toBeUndefined();
    }
    const before = calls().length;
    for (const number of ['AB12345?x=1', '../variants', 'AB/12345', 'AB 12\n345', '<b>AB</b>', '-AB12', 'AB12-', '%41B1', 'AB12345&number=1']) {
      const refused = await gw.callTool('value_car', { number, mileage: 1000 });
      expect(refused.isError, number).toBe(true);
      expect(texts(refused).join(' '), number).toContain('Ugyldigt input');
    }
    expect(calls()).toHaveLength(before);
  });

  it('asks for a number or a variant, and refuses an answer it cannot read, in Danish', async () => {
    const { gw, calls } = valuationGateway({ [`GET ${VALUATION_URL}`]: { raw: 'Service Unavailable 00000009' } });
    const nothing = await gw.callTool('value_car', { mileage: 1000 });
    expect(texts(nothing).join(' ')).toContain(NOTHING_TO_VALUE);
    expect(calls()).toHaveLength(0);
    const unreadable = await gw.callTool('value_car', { variantId: VARIANT, mileage: 1000 });
    expect(unreadable.isError).toBe(true);
    expect(texts(unreadable).join(' ')).toContain('kan læses som en vurdering');
    expect(JSON.stringify(unreadable)).not.toContain('00000009');
  });
});

describe('the recent changes', () => {
  it('ask the Listing API for its delta answer, and sort the listings into added, changed and removed', async () => {
    const fetchImpl = stubFetch({
      [`GET ${EXPORT_URL}`]: {
        body: exportBody([
          vehicle(1, { CreatedDate: '24-11-2026 09:00:00', ModifiedDate: '24-11-2026 09:00:00' }),
          vehicle(2, { CreatedDate: '01-09-2026 09:00:00', ModifiedDate: '23-11-2026 15:00:00' }),
          vehicle(3, { CreatedDate: '01-10-2026 09:00:00', DeletedDate: '21-11-2026 12:00:00' }),
          // The leasing listing of the same car leaves with it: two listings, one car.
          vehicle(4, { VehicleSourceId: carId(3), CreatedDate: '11-10-2026 09:00:00', DeletedDate: '21-11-2026 12:00:00', PriceType: 'Leasing' }),
        ]),
      },
    });
    const gw = createBilinfoGateway(gatewayOptions({ fetchImpl: fetchImpl as unknown as typeof fetch }));
    const result = await gw.callTool('recent_changes', { sinceDays: 7 });
    expect(result.isError, texts(result).join(' ')).toBeUndefined();
    expect(new URL(String(fetchImpl.mock.calls[0]?.[0])).searchParams.get('sinceDays')).toBe('7');
    const changes = result.structuredContent as unknown as ReturnType<typeof recentChanges>;
    expect(changes).toMatchObject({ sinceDays: 7, from: '2026-11-18' });
    expect(changes.added.vehicles.map(row => row.vehicleId)).toEqual([listingId(1)]);
    expect(changes.changed.vehicles.map(row => [row.vehicleId, row.modifiedDate])).toEqual([[listingId(2), '2026-11-23']]);
    expect(changes.removed).toMatchObject({ listings: 2, cars: 1, averageDaysForSale: 46 });
    expect(changes.removed.vehicles[0]).toMatchObject({ removedDate: '2026-11-21', daysForSale: 51 });
    expect(changes.removed.vehicles[0]).not.toHaveProperty('daysSinceCreated');
  });

  it('cover seven days unless asked for others, and never more than fourteen', async () => {
    expect(recentChanges([], 7, TODAY)).toMatchObject({ from: '2026-11-18', added: { listings: 0 }, removed: { listings: 0, cars: 0 } });
    const fetchImpl = stubFetch({ [`GET ${EXPORT_URL}`]: { body: exportBody([]) } });
    const gw = createBilinfoGateway(gatewayOptions({ fetchImpl: fetchImpl as unknown as typeof fetch }));
    await gw.callTool('recent_changes', {});
    expect(new URL(String(fetchImpl.mock.calls[0]?.[0])).searchParams.get('sinceDays')).toBe('7');
    const tooMany = await gw.callTool('recent_changes', { sinceDays: 30 });
    expect(tooMany.isError).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
