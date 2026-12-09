/* Autodex starter cars: published 0-60 mph times and top speeds for one named version of each.
   Used by the dev menu's "Unlock starter cars" and as figures for these models in races.
   Every other car's figures come from the scanner's spec lookup (api/scan.js, kind "specs").
   t60: 0-60 mph in seconds. t30: 0-30 mph if published, else 0. vmax: top speed in mph (limited where the maker limits it).
   power: ev, hybrid or gas. drive: awd, rwd or fwd. */
globalThis.AUTODEX_SPECS = {
  "Tesla|Model 3": { trim: "Performance", years: "2024-", t60: 2.9, t30: 0, vmax: 163, power: "ev", drive: "awd" },
  "Tesla|Model S": { trim: "Plaid (Track Package)", years: "2021-", t60: 1.99, t30: 0, vmax: 200, power: "ev", drive: "awd" },
  "Porsche|911": { trim: "Turbo S (992)", years: "2021-2024", t60: 2.6, t30: 0, vmax: 205, power: "gas", drive: "awd" },
  "Ford|Mustang": { trim: "GT (S650)", years: "2024-", t60: 4.3, t30: 0, vmax: 155, power: "gas", drive: "rwd" },
  "Chevrolet|Corvette": { trim: "Stingray Z51 (C8)", years: "2020-", t60: 2.9, t30: 0, vmax: 194, power: "gas", drive: "rwd" },
  "Honda|Civic": { trim: "Type R (FL5)", years: "2023-", t60: 5.0, t30: 0, vmax: 171, power: "gas", drive: "fwd" },
  "Toyota|Prius": { trim: "XLE (5th gen)", years: "2023-", t60: 7.2, t30: 0, vmax: 112, power: "hybrid", drive: "fwd" },
  "Toyota|Corolla": { trim: "LE 2.0 sedan", years: "2020-", t60: 8.2, t30: 0, vmax: 115, power: "gas", drive: "fwd" },
  "Toyota|GR Supra": { trim: "3.0", years: "2020-", t60: 3.9, t30: 0, vmax: 155, power: "gas", drive: "rwd" },
  "BMW|M3": { trim: "Competition xDrive (G80)", years: "2022-", t60: 3.4, t30: 0, vmax: 155, power: "gas", drive: "awd" },
  "Lamborghini|Huracán": { trim: "EVO AWD", years: "2020-2024", t60: 2.9, t30: 0, vmax: 202, power: "gas", drive: "awd" },
  "Bugatti|Chiron": { trim: "Chiron", years: "2016-2022", t60: 2.4, t30: 0, vmax: 261, power: "gas", drive: "awd" },
  "Nissan|GT-R": { trim: "Premium (R35)", years: "2017-2024", t60: 2.9, t30: 0, vmax: 196, power: "gas", drive: "awd" },
  "Mazda|MX-5": { trim: "Miata 2.0 (ND2)", years: "2019-", t60: 5.7, t30: 0, vmax: 135, power: "gas", drive: "rwd" },
  "Jeep|Wrangler": { trim: "Rubicon 392", years: "2021-", t60: 4.5, t30: 0, vmax: 99, power: "gas", drive: "awd" },
  "Ford|F-150": { trim: "Raptor R", years: "2023-", t60: 3.6, t30: 0, vmax: 112, power: "gas", drive: "awd" },
  "Rivian|R1T": { trim: "Quad-Motor", years: "2022-", t60: 3.0, t30: 0, vmax: 110, power: "ev", drive: "awd" },
  "Dodge|Challenger": { trim: "SRT Hellcat Redeye", years: "2019-2023", t60: 3.4, t30: 0, vmax: 203, power: "gas", drive: "rwd" },
  "Volkswagen|Golf": { trim: "GTI (Mk8)", years: "2022-", t60: 5.9, t30: 0, vmax: 155, power: "gas", drive: "fwd" },
  "McLaren|720S": { trim: "720S", years: "2017-2023", t60: 2.8, t30: 0, vmax: 212, power: "gas", drive: "rwd" },
  "Ferrari|SF90 Stradale": { trim: "SF90 Stradale", years: "2020-", t60: 2.5, t30: 0, vmax: 211, power: "hybrid", drive: "awd" },
  "Kia|EV6": { trim: "GT", years: "2023-", t60: 3.4, t30: 0, vmax: 161, power: "ev", drive: "awd" },
  "Hyundai|Ioniq 5 N": { trim: "Ioniq 5 N", years: "2025-", t60: 3.4, t30: 0, vmax: 162, power: "ev", drive: "awd" },
  "Lucid|Air": { trim: "Sapphire", years: "2024-", t60: 1.89, t30: 0, vmax: 205, power: "ev", drive: "awd" },
};
