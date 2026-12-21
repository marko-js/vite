# Loading

```html
<div
  id="server"
>
  <div>
    Hello Server
  </div>
</div>
<button
  id="toggle"
>
  Toggle
</button>
<div
  id="client"
/>
```

# Step 0
browser.window.document.querySelector("#toggle").click()

```diff
-/>+>
  <div>
    Hello Client
  </div>
</div>
```

# HMR 0 (Reload)
src/tags/grandchild-tag.marko: "Hello ${input.name}" → "Hi ${input.name}"

Transformed:
- client: src/tags/child-tag.marko
- client: src/tags/grandchild-tag.marko
- client: src/template.client-entry.marko
- client: src/template.marko
- ssr: src/tags/child-tag.marko
- ssr: src/tags/grandchild-tag.marko
- ssr: src/template.marko
- ssr: src/template.server-entry.marko

```diff
-    Hello Server
+    Hi Server
->
  <div>
    Hello Client
  </div>
</div>+/>
```

# HMR 0 Step 0
browser.window.document.querySelector("#toggle").click()

```diff
-/>+>
  <div>
    Hi Client
  </div>
</div>
```

# HMR 1 (Reload)
src/tags/grandchild-tag.marko: "Hi ${input.name}" → "Hey ${JSON.parse(JSON.stringify(input)).name}"

Transformed:
- client: src/tags/child-tag.marko
- client: src/tags/grandchild-tag.marko
- client: src/template.client-entry.marko
- client: src/template.marko
- ssr: src/tags/child-tag.marko
- ssr: src/tags/grandchild-tag.marko
- ssr: src/template.marko
- ssr: src/template.server-entry.marko

```diff
-    Hi Server
+    Hey Server
->
  <div>
    Hi Client
  </div>
</div>+/>
```

# HMR 1 Step 0
browser.window.document.querySelector("#toggle").click()

```diff
-/>+>
  <div>
    Hey Client
  </div>
</div>
```

# HMR 2 (Reload)
src/tags/grandchild-tag.marko: "<div>" → "<let/count=0>\n<div onClick() { count++ }>"
src/tags/grandchild-tag.marko: "</div>" → " (${count})</div>"

Transformed:
- client: src/tags/child-tag.marko
- client: src/tags/grandchild-tag.marko
- client: src/template.client-entry.marko
- client: src/template.marko
- ssr: src/tags/child-tag.marko
- ssr: src/tags/grandchild-tag.marko
- ssr: src/template.marko
- ssr: src/template.server-entry.marko

```diff
-    Hey Server
+    Hey Server (0)
->
  <div>
    Hey Client
  </div>
</div>+/>
```

# HMR 2 Step 0
browser.window.document.querySelector("#server div").click()

```diff
-    Hey Server (0)
+    Hey Server (1)

```

# HMR 2 Step 1
browser.window.document.querySelector("#toggle").click()

```diff
-/>+>
  <div>
    Hey Client (0)
  </div>
</div>
```

# HMR 3 (No Reload)
src/notes.txt: "no template" → "still no template"

Transformed: nothing

(no change)

