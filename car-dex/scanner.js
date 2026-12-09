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

  globalThis.AUTODEX_SCAN = { BODY, INTERIORS, CAR_SCHEMA, INTERIOR_SCHEMA, carPrompt, CAR_SHAPE, interiorPrompt, INTERIOR_SHAPE };
})();
