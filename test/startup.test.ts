import { assert } from "chai";
import { config } from "../package.json";

describe("Prism Notes startup", function () {
  it("registers the plugin instance on Zotero", function () {
    // @ts-expect-error - Plugin instance is dynamically registered at runtime
    assert.isNotEmpty(Zotero[config.addonInstance]);
  });
});
