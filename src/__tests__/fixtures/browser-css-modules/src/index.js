import linked from "linked";

import app from "./app.marko";

const root = document.getElementById("app");
app.mount({}, root);
linked.mount({}, root);
