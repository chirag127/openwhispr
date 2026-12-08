// Fork-only auto-learn: the enhancer lists terms it corrected from context in
// a trailer that is never pasted.
const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/utils/correctedTermsTrailer.ts");

test("the trailer is cut off and its terms returned", async () => {
  const { extractCorrectedTerms } = await load();
  assert.deepEqual(
    extractCorrectedTerms(
      'Deploy to Kubernetes now.\n<corrected_terms>["Kubernetes"]</corrected_terms>'
    ),
    { text: "Deploy to Kubernetes now.", terms: ["Kubernetes"] }
  );
  assert.deepEqual(
    extractCorrectedTerms('Ok.\n<CORRECTED_TERMS> ["a", "b"] </Corrected_Terms>\n'),
    { text: "Ok.", terms: ["a", "b"] }
  );
});

test("text without a trailer is returned unchanged", async () => {
  const { extractCorrectedTerms } = await load();
  const text = "  keep my spacing\n\n";
  assert.deepEqual(extractCorrectedTerms(text), { text, terms: [] });
});

test("only the last trailer is cut, and a dangling fence goes with it", async () => {
  const { extractCorrectedTerms } = await load();
  assert.deepEqual(
    extractCorrectedTerms(
      'Use the <corrected_terms> tag here.\n```xml\n<corrected_terms>["x"]</corrected_terms>\n```'
    ),
    { text: "Use the <corrected_terms> tag here.", terms: ["x"] }
  );
  assert.deepEqual(
    extractCorrectedTerms("```js\nconst a = 1;\n```\n<corrected_terms>[]</corrected_terms>"),
    { text: "```js\nconst a = 1;\n```", terms: [] },
    "a closed fence in the content is kept"
  );
});

test("bad JSON or an unclosed trailer still removes the trailer", async () => {
  const { extractCorrectedTerms } = await load();
  assert.deepEqual(extractCorrectedTerms("Hi.\n<corrected_terms>[oops"), {
    text: "Hi.",
    terms: [],
  });
  assert.deepEqual(extractCorrectedTerms('Hi.\n<corrected_terms>{"a":1}</corrected_terms>'), {
    text: "Hi.",
    terms: [],
  });
  assert.deepEqual(
    extractCorrectedTerms(
      'Hi.\n<corrected_terms>["ok", 5, null, {"term":"Obj"}]</corrected_terms>'
    ),
    { text: "Hi.", terms: ["ok", "Obj"] }
  );
});

test("only short, new terms that appear in the output are learnable", async () => {
  const { filterLearnableTerms } = await load();
  const output = "Ask Priyanka to run kubectl in openwhispr-data, then email the SAP AI Core team.";
  const learnable = filterLearnableTerms(
    [
      "Priyanka",
      "kubectl",
      "priyanka",
      "openwhispr-data",
      "SAP AI Core",
      "missing term",
      "email",
      "",
      "two\nlines",
      "a b c d e f g",
      "x".repeat(65),
      "Known",
    ],
    {
      output: `${output} Known`,
      rawText: "ask prianka to run cube control in open whisper data then email",
      dictionary: ["known"],
    }
  );
  assert.deepEqual(learnable, ["Priyanka", "kubectl", "openwhispr-data", "SAP AI Core"]);
});

test("at most ten terms are learned", async () => {
  const { filterLearnableTerms } = await load();
  const terms = Array.from({ length: 15 }, (_, i) => `Term${i}`);
  assert.equal(
    filterLearnableTerms(terms, { output: terms.join(" "), rawText: "", dictionary: [] }).length,
    10
  );
});
