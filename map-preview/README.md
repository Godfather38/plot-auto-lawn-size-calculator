# Mowprint local map preview

Run from the map-preview folder: node setup.mjs, then node preview.mjs. Open http://localhost:8814/. This binds to loopback only. The setup verifies the exact existing public model assets by SHA-256 rather than adding a second copy to Git.

Hybrid overlays OpenFreeMap roads and place names on the existing USDA NAIP imagery. Aerial removes the overlay, and Streets uses the painted FLOODplain map without flood or simulation layers.
The Mowprint calculator, original browser model, and parcel feeds are copied from the deployed app. They still need internet for imagery and map data. The preview sends no Cloudflare analytics.
Map renderer adapted from Godfather38/FLOODplain main, commit a06bf4a35dcaa8777eedf2c04916e730942b72bb. Vendor licenses are alongside the corresponding files.
