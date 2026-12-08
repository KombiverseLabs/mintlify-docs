# Navigation labels

`<code>.json` maps an English tab or group name from `docs.json` to its
localized name; `sync-navigation.mjs` applies it when it rebuilds a locale
branch.

A value identical to the English key is deliberate for a product name
(`Kits`, `Apps` in their product sense), a technical abbreviation (`CLI`) and a
loanword that is the ordinary German interface word (`Start`, `Changelog`,
`Nodes`). Do not "translate" these by hand: change one only when the locale's
own interface word changes, and keep every locale file keyed by the same
English names.
