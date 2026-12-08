# Changelog

## Unreleased

- `bilinfo_save_car`: `pictures`, `description` and `extraEquipment` are now
  required. Bilinfo sets a car to exactly what a request holds and has no
  partial update or read-back, so a change that left them out emptied the
  car's pictures, text and equipment. An empty list or text removes them on
  purpose; a request without them is refused before anything is sent.

## 0.2.0

- `bilinfo_vehicle_pictures`: the pictures of a car for sale as MCP image
  content an AI app can show and look at, in 400, 640 or 1200 px, with the
  addresses of all its pictures and its video and 360-degree picture. Read
  only from Bilinfo's picture host (exactly `billeder.bilinfo.net`; other
  addresses are left out), without credentials, sent
  once, no redirect, at most 15 seconds and 1.5 MB per picture and 6 per
  call; nothing is kept. In the gateway the pictures come in `images` on the
  result, apart from `content`.
- `bilinfo_value_car`: Bilinfo's valuation of a car (Vehicle Valuation API,
  version 2): advertising price, trade-in price and similar cars, by
  registration number or VIN (looked up in the model catalog first) or by
  variant id. A number that fits several variants gives them back to choose
  from, and nothing is valued.
- `bilinfo_recent_changes`: the listings added, changed and removed (sold or
  deleted) the last 1-14 days, from the Listing API's delta answer
  (`sinceDays`), with the days each removed car was for sale.
- `bilinfo_check_connection` also says whether the connection reaches the
  Vehicle Valuation API (`valuation`).

## 0.1.0

- First version, built from the MCP server template: ten tools for a car
  dealer's everyday work in Bilinfo, from the APIs Bilinfo publishes on
  developer.bilinfo.net (read 27 November 2026).
- Listing API (HTTP Basic): `bilinfo_list_vehicles` lists a dealer's vehicles
  for sale with filters (make, model, fuel, price range, model year, free
  text), sorting and paging; `bilinfo_get_vehicle` returns one listing with
  every field Bilinfo sends; `bilinfo_stock_overview` counts listings and
  cars, adds up asking prices per price type and groups cars by make and by
  days since they were created in Bilinfo.
- Car API (OAuth 2.0, client credentials): `bilinfo_save_car` creates a car
  for the instance's dealer or changes one the connection created (the whole
  car, with a version that only grows), including taking its ad off Bilbasen
  and DBA with visibility `Internal`; `bilinfo_mark_car_sold` marks a car as
  sold; `bilinfo_list_car_options` reads the colours, upholstery and extra
  equipment a car's ids come from. Bilinfo's answer to a change is passed on
  as its status number and our own Danish sentence, never Bilinfo's message.
- Leads API: `bilinfo_list_leads` reads the dealer's leads from Bilbasen,
  Bilinfo and DBA by version; `bilinfo_update_lead` sets a lead's status and,
  when given, the customer's contact details, after reading the lead by its
  version and finding it to be the dealer's own and unchanged.
- Model Catalog: `bilinfo_find_model` looks a car up by registration number,
  VIN, or make, model, year and fuel, for the variant id a car needs.
- `bilinfo_check_connection` says which parts of Bilinfo the connection
  reaches, from one small request per API, and passes on nothing Bilinfo
  answered. The three changes are marked `write`, not `destructive`: none
  deletes anything.
- Changes are off by default, logged before they are sent, sent once, and out
  of reach of the read tools. Nothing deletes a car or a lead. A change with
  `actAs` is refused: Bilinfo's APIs have no users to act as.
- `BILINFO_ENVIRONMENT=qa` uses Bilinfo's QA addresses; an optional
  subscription key of Bilinfo's API gateway is sent to the Car API, Leads API
  and Model Catalog.
- Nothing is stored: every tool call asks Bilinfo and passes the answer on.
  No answer is kept between calls, and neither is the access token.
- Access tokens are redacted while they can be in use, and the standalone
  MCP server redacts its results and withholds one that still holds a
  secret, as the gateway does.
- No credential is refused for its form: any length, with spaces, with æ, ø
  and å, or with words that also stand in the server's own texts. Secrets
  that can be told from ordinary text are redacted as whole values and
  checked for in every output.
- Tool titles and descriptions, errors and refusals are in Danish.
- Gateway (`./gateway`) in the template's shape: explicit credentials,
  instance policy from the host, call scopes, the sink check and a frozen
  tool catalog with the upstream request of each tool.
