`wikidata-Q42.json` is the recorded public Wikidata API response fetched on 2026-12-14
through the existing aiwb-assoc HTTP transport/User-Agent, with:

`action=wbgetentities&ids=Q42&props=labels|descriptions|aliases&languages=ru|en|uk|nl&maxlag=5&format=json`

Source: https://www.wikidata.org/w/api.php

Tests read only this file, never the network. Missing language labels stay empty;
the importer does not invent translations or alter the keeper's local title.
