```
Build failed with 1 error:

[plugin marko-vite:pre] src/template.marko:2:1
CompileError: The [`<if>` tag](https://markojs.com/docs/reference/core-tag#if--else) requires a [`value=` attribute](https://markojs.com/docs/reference/language#shorthand-value). (src/template.marko:2:2), and 1 more error
  1 | <let/x=1>
> 2 | <if>a</if>
    |  ^^ The [`<if>` tag](https://markojs.com/docs/reference/core-tag#if--else) requires a [`value=` attribute](https://markojs.com/docs/reference/language#shorthand-value).
  3 | <if>b</if>
  4 |
```
