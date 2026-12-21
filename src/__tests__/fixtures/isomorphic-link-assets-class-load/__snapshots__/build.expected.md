# Loading

```html
<script
  async=""
  crossorigin=""
  src="/assets/stateful.load-[hash].marko-[hash].js"
  type="module"
/>
<link
  crossorigin=""
  href="/assets/[hash].js"
  rel="modulepreload"
/>
<div
  id="clickable"
>
  Mounted: true Clicks: 0
</div>
```

# Step 0
browser.window.document.querySelector("#clickable").click()

```diff
-  Mounted: true Clicks: 0
+  Mounted: true Clicks: 1

```

