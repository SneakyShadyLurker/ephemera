import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ChangeRuns } from "./ChangeRuns.tsx";

it("writes a hostile replacement as text: no element, no link", () => {
  const hostile =
    'Fine. <img src="http://127.0.0.1:9/beacon" onerror="alert(1)"> [map](http://127.0.0.1:9/link) **bold**';
  const markup = renderToStaticMarkup(
    <ChangeRuns
      change={{
        kind: "change",
        id: "4",
        find: "Fine.",
        replace: hostile,
      }}
      at={4}
      number={2}
      total={6}
      field="Description"
      whyId="why-4"
      decision="accepted"
    />,
  );
  expect(markup).not.toMatch(/<(img|a|strong)\b/);
  expect(markup).toContain("&lt;img src=&quot;http://127.0.0.1:9/beacon&quot;");
  expect(markup).toContain("[map](http://127.0.0.1:9/link)");
});
