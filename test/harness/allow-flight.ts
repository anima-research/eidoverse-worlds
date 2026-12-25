/** A flight provider that grants the named identities and nobody else, for suites that need a flier without a world's
 *  grant. It lives here, not in shared/, so nothing shipped can grant itself flight with it. */
export const allowFlight = (allow: string[]) => ({
  name: "test",
  flightCapability: ({ identity }: { identity?: string } = {}) => (allow.includes(identity ?? "") ? { enabled: true, source: "test" } : { enabled: false, reason: "not in the test's list" }),
});
