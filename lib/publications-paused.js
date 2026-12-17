// Editorial posts remain paused unless the runtime explicitly opts in with TEXT_PUBLICATIONS_PAUSED=false.
// An unset, empty, or unexpected value is fail-safe and keeps public text posts disabled.
function isPaused() {
  return String(process.env.TEXT_PUBLICATIONS_PAUSED ?? "true").trim().toLowerCase() !== "false";
}

module.exports = { isPaused };
