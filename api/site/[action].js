const { send } = require("../../lib/http");
const handlers = {
  "club-access": require("../../lib/handlers/site-club-access"),
  "club-application": require("../../lib/handlers/site-club-application"),
};

module.exports = async function handler(req, res) {
  const action =
    (req.query && req.query.action) ||
    String(req.url || "").split("?")[0].split("/").pop();
  const fn = handlers[action];
  if (!fn) return send(res, 404, { ok: false });
  return fn(req, res);
};
