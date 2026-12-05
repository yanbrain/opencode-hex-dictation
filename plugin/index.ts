import { Plugin } from "@opencode/plugin"

/**
 * Server part only exists to give the plugin its id. The dictation itself is
 * driven from the GUI main process, on the machine where Hex runs.
 */
export default Plugin.define({
  id: "hex-dictation",
  async setup() {},
})
