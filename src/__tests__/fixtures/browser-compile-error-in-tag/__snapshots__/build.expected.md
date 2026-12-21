```
Build failed with 1 error:

[plugin marko-vite:pre] src/template.marko
CompileError: The [`<if>` tag](https://markojs.com/docs/reference/core-tag#if--else) requires a [`value=` attribute](https://markojs.com/docs/reference/language#shorthand-value). (src/tags/broken-tag.marko:3:4)
  1 | <let/x=1>
  2 | <div>
> 3 |   <if>a</if>
    |    ^^ The [`<if>` tag](https://markojs.com/docs/reference/core-tag#if--else) requires a [`value=` attribute](https://markojs.com/docs/reference/language#shorthand-value).
  4 | </div>
  5 |
```
