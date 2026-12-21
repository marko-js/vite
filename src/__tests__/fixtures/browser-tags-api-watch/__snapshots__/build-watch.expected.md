# Loading

```html
<div
  id="page"
>
  <span>
    Hello World
  </span>
  <div>
    Color: rgb(0, 0, 0)
  </div>
</div>
```

# Change 0 (Rebuilt)
src/tags/child-tag.marko: "Hello ${input.name}" → "Hey ${JSON.parse(JSON.stringify(input)).name}"

```diff
-    Hello World
+    Hey World

```

# Change 1 (Build Failed)
src/template.marko: "<color-probe/>" → "<color-probe/>\n  <greeting/>"

```
Build failed with 1 error:

[plugin marko-vite:pre] src/template.marko:4:3
CompileError: Unable to find entry point for [custom tag](https://markojs.com/docs/reference/custom-tag#relative-custom-tags) `<greeting>`. (src/template.marko:4:4)
  2 |   <child-tag name="World"/>
  3 |   <color-probe/>
> 4 |   <greeting/>
    |    ^^^^^^^^ Unable to find entry point for [custom tag](https://markojs.com/docs/reference/custom-tag#relative-custom-tags) `<greeting>`.
  5 | </div>
  6 |
```

# Change 2 (Rebuilt)
src/tags/greeting.marko: created with "<b>Greeting</b>\n"

```html
<div
  id="page"
>
  <span>
    Hey World
  </span>
  <div>
    Color: rgb(0, 0, 0)
  </div>
  <b>
    Greeting
  </b>
</div>
```

# Change 3 (Rebuilt)
src/template.style.css: created with "div { color: blue }\n"

```diff
-    Color: rgb(0, 0, 0)
+    Color: rgb(0, 0, 255)

```

# Change 4 (Rebuilt)
src/notes.txt: created with "Notes that no template reads.\n"

(no change)

