import { expect, it, vi } from "vitest";
import { OFFER_REQUEST, prefillOffer } from "./offer.ts";

it("the offer fills an empty request and keeps one the owner typed", () => {
  const setRequest = vi.fn();
  prefillOffer({ request: "Make her older.", setRequest });
  expect(setRequest).not.toHaveBeenCalled();
  prefillOffer({ request: " \n", setRequest });
  expect(setRequest).toHaveBeenCalledWith(OFFER_REQUEST);
});
