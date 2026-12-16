# Loading

```html
<div
  id="implicit"
>
  <div
    id="clickable"
  >
    Color: rgb(0, 128, 0)
  </div>
</div>
```

# HMR 0 (No Reload)
src/template.marko: "div { color: green }" → "div { color: blue }"

(no change)

# HMR 0 Step 0
browser.window.document.querySelector("#clickable").click()

```diff
-    Color: rgb(0, 128, 0)
+    Color: rgb(0, 0, 255)

```

# HMR 1 (No Reload)
src/components/layout-component.marko: "color: inherit" → "color: red"

(no change)

# HMR 1 Step 0
browser.window.document.querySelector("#clickable").click()

```diff
-    Color: rgb(0, 0, 255)
+    Color: rgb(255, 0, 0)

```

