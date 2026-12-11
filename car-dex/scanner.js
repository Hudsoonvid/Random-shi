/* Autodex scan settings, shared by the page and the server (api/scan.js).
   No keys or secrets here: the key lives only in the server's environment. */
(() => {
  const BODY = ["sedan", "suv", "hatchback", "coupe", "convertible", "pickup", "wagon", "van", "other"];
  const INTERIORS = ["Not visible", "All black", "Black and white", "Cream", "Other"];
  const q = (xs) => xs.map((x) => `"${x}"`).join(", ");

  const CAR_SCHEMA = {
    type: "object", additionalProperties: false,
    required: ["isCar", "make", "model", "trim", "bodyStyle", "yearFrom", "yearTo", "colorName", "paintName", "colorHex", "interior", "confidence", "clue"],
    properties: {
      isCar: { type: "boolean" }, make: { type: "string" }, model: { type: "string" }, trim: { type: "string" },
      bodyStyle: { type: "string", enum: BODY }, yearFrom: { type: "integer" }, yearTo: { type: "integer" },
      colorName: { type: "string" }, paintName: { type: "string" }, colorHex: { type: "string" },
      interior: {
        type: "object", additionalProperties: false, required: ["visible", "color", "details"],
        properties: { visible: { type: "boolean" }, color: { type: "string", enum: INTERIORS }, details: { type: "string" } },
      },
      confidence: { type: "string", enum: ["high", "medium", "low"] }, clue: { type: "string" },
    },
  };
  const INTERIOR_SCHEMA = {
    type: "object", additionalProperties: false, required: ["isInterior", "color", "details"],
    properties: { isInterior: { type: "boolean" }, color: { type: "string", enum: INTERIORS }, details: { type: "string" } },
  };

  function carPrompt(makes) {
    return `You are the identification engine of Autodex, a car-spotting collection app. Identify the main car in the photo.
- make: the manufacturer. Use the spelling from the make list below when it is listed.
- model: the base model name only, without the make or trim (for example "Model 3", "F-150", "3 Series", "Civic", "911"). Give the real model name as the maker writes it.
- trim: generation, trim or variant if you can tell (for example "Highland", "Long Range", "Type R", "M Sport", "Carrera S"), else "".
- yearFrom, yearTo: the model-year range this exact generation and styling could be, as narrow as the visible details allow.
- colorName: the plain colour ("White", "Dark grey", "Blue"). paintName: the maker's paint name only if you are fairly sure, else "". colorHex: a #rrggbb swatch of the paint as it looks.
- bodyStyle: one of ${BODY.join(", ")}.
- interior: only for a Tesla whose interior can be seen (through the windows, or an interior photo). color is one of ${q(INTERIORS)}; details is a short note on seats, trim, steering wheel or yoke and screen. For anything else: visible false, color "Not visible", details "".
- confidence: high, medium or low. clue: one short sentence naming the detail that gave it away (grille, lights, badge, shape).
- If there is no car in the photo, set isCar false, strings "", years 0, bodyStyle "other".
Makes: ${(makes || []).join(", ")}`;
  }
  const CAR_SHAPE = `\nReply with only one JSON object with exactly these keys, like: {"isCar":true,"make":"Honda","model":"Civic","trim":"Sport","bodyStyle":"sedan","yearFrom":2022,"yearTo":2024,"colorName":"Blue","paintName":"Aegean Blue Metallic","colorHex":"#2f4f8f","interior":{"visible":false,"color":"Not visible","details":""},"confidence":"high","clue":"Thin full-width grille bar and hexagon fog-light trim"}`;

  function interiorPrompt(model) {
    return `This should be a photo of the inside of a Tesla ${String(model || "").slice(0, 60)}. Describe its interior for a car-spotting log.
- isInterior: false if this is not a car interior.
- color: one of ${q(INTERIORS)} for the seat colour scheme.
- details: one short sentence: seat colour, dash trim (wood, carbon, textile, white), steering wheel or yoke, screen layout, ambient lighting, and which refresh it looks like if you can tell.`;
  }
  const INTERIOR_SHAPE = `\nReply with only one JSON object like: {"isInterior":true,"color":"Black and white","details":"White seats, textile dash with ambient light strip, round wheel, single centre screen (Highland)"}`;

  /* Performance figures for racing: one request covers up to 25 cars, text only. */
  const SPECS_SCHEMA = {
    type: "object", additionalProperties: false, required: ["cars"],
    properties: {
      cars: {
        type: "array",
        items: {
          type: "object", additionalProperties: false,
          required: ["i", "known", "trim", "years", "zeroTo60", "zeroTo30", "topSpeedMph", "power", "drive"],
          properties: {
            i: { type: "integer" }, known: { type: "boolean" }, trim: { type: "string" }, years: { type: "string" },
            zeroTo60: { type: "number" }, zeroTo30: { type: "number" }, topSpeedMph: { type: "number" },
            power: { type: "string", enum: ["ev", "hybrid", "gas"] }, drive: { type: "string", enum: ["awd", "rwd", "fwd"] },
          },
        },
      },
    },
  };
  function specsPrompt(cars) {
    const list = (cars || []).map((c, i) => `${i}. ${[c.make, c.model, c.trim].filter(Boolean).join(" ")}${c.year ? " (" + c.year + ")" : ""}`).join("\n");
    return `You supply real performance figures for Autodex, a car-spotting app that races the cars its users have photographed.
For each car below give the figures published by the maker or measured in major road tests (Car and Driver, Motor Trend and similar) for that version.
- i: the car's number from the list.
- trim: the exact version the figures are for. If no trim is given, use the most common version and name it. years: the model years those figures apply to, like "2021-2024".
- zeroTo60: 0-60 mph in seconds. zeroTo30: 0-30 mph in seconds only if it is commonly published, else 0. topSpeedMph: top speed in mph, the limited figure where the maker limits it.
- power: ev, hybrid or gas (diesel counts as gas). drive: awd, rwd or fwd.
- known: true only if these are figures you know for this version. If you are not sure, give your closest estimate and set known false. Never leave a car out.
Cars:
${list}`;
  }
  const SPECS_SHAPE = `\nReply with only one JSON object like: {"cars":[{"i":0,"known":true,"trim":"Long Range AWD","years":"2024-","zeroTo60":4.2,"zeroTo30":0,"topSpeedMph":125,"power":"ev","drive":"awd"}]}`;

  globalThis.AUTODEX_SCAN = { BODY, INTERIORS, CAR_SCHEMA, INTERIOR_SCHEMA, carPrompt, CAR_SHAPE, interiorPrompt, INTERIOR_SHAPE, SPECS_SCHEMA, specsPrompt, SPECS_SHAPE };
})();
