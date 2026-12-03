import { describe, expect, it } from "vitest";
import { testBillingRefusal } from "./stripe.server";

describe("testBillingRefusal", () => {
  it("refuses a customer for a test address", () => {
    expect(testBillingRefusal("/customers", "POST", "email=a%40test.jfeffect.invalid")).toMatch(/can't use live billing/);
    expect(testBillingRefusal("/checkout/sessions", "POST", "customer_email=x%40y.test")).not.toBeNull();
  });
  it("leaves real addresses and reads alone", () => {
    expect(testBillingRefusal("/customers", "POST", "email=a%40gmail.com")).toBeNull();
    expect(testBillingRefusal("/customers", "GET", undefined)).toBeNull();
    expect(testBillingRefusal("/prices", "POST", "email=a%40x.invalid")).toBeNull();
  });
});
