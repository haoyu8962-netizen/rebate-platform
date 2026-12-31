# Third-party notices for `@couli/api`

- **Applies to:** the npm package `canvaskit-wasm`, exact version `0.42.0`, entry point `canvaskit-wasm/full`. The package's own `LICENSE` covers Skia only, so the components compiled into its WebAssembly binary are credited here.
- **Basis of the list:** `modules/canvaskit/compile.sh`, `modules/canvaskit/Makefile`, `modules/canvaskit/BUILD.gn` and `DEPS` of the Skia repository at tag `canvaskit/0.42.0`. The list was derived from these build files and the upstream license files, not from a scan of every source file.
- **On upgrade:** whenever the version of `canvaskit-wasm` changes, re-check the component list, the pinned commits and the notices against the new tag, and update this file in the same change.

This is a list of credits, not a copy of the license texts. The full text of each license is in the named file of the upstream project, at the commit given. "Commit" is the revision pinned by Skia's `DEPS`. Copyright lines are copied from the upstream license files; where that was not possible, the entry says "see the upstream license file".

## Required acknowledgements

FreeType is used under the FreeType License (FTL), not under the GPLv2 alternative:

> Portions of this software are copyright © The FreeType Project (https://freetype.org). All rights reserved.

libjpeg-turbo, under the IJG License:

> This software is based in part on the work of the Independent JPEG Group.

## Components

### Skia

- License: `BSD-3-Clause`
- Source: Skia, tag `canvaskit/0.42.0`, file `LICENSE`
- `src/core/SkChecksum.cpp` contains a copy of the wyhash hash function. The file carries Skia's own copyright header and names the wyhash project as the origin; it does not state a separate license for that code, and the wyhash project's own license file was not read for this entry.

```text
Copyright (c) 2011 Google Inc. All rights reserved.
```

### skcms

- License: `BSD-3-Clause`
- Source: part of the Skia repository (`modules/skcms`), tag `canvaskit/0.42.0`, file `LICENSE`

```text
Copyright (c) 2018 Google Inc. All rights reserved.
```

### FreeType

- License: `FTL` (chosen from the dual license FTL or GPLv2; the GPLv2 option is not used)
- Source: FreeType, commit `264b5fbf5b912b39f98d038bf75d39be0a73f21b`, files `LICENSE.TXT` and `docs/FTL.TXT`
- Copyright: see the upstream license file `docs/FTL.TXT`; the required acknowledgement is above. Its wording follows the credit text in `docs/FTL.TXT` of the upstream FreeType repository as read on 2026-12-31 (current revision, not the pinned commit). That text has a `<year>` field to be filled from the FreeType version in use; the year of the pinned commit was not determined, so the field is left out here.

`LICENSE.TXT` also names these parts under other permissive terms:

- BDF and PCF drivers, `src/base/fthash.c` and `include/freetype/internal/fthash.h`: a license similar to that of the X Window System (`src/bdf/README`, `src/pcf/README`)
- gzip module: zlib license (`src/gzip/zlib.h`)
- `src/autofit/ft-hb-ft.c`, `src/autofit/ft-hb-decls.h`, `src/autofit/ft-hb-types.h` and `src/autofit/hb-script-list.h`: code from HarfBuzz, "Old MIT" license
- MD5 checksum support (development debugging only): public domain

### HarfBuzz

- License: "Old MIT" (`MIT-Modern-Variant`)
- Source: HarfBuzz, commit `9cb1fee51069b206effb4736e443b038d230789d`, file `COPYING`

```text
Copyright © 2010-2022  Google, Inc.
Copyright © 2015-2020  Ebrahim Byagowi
Copyright © 2019,2020  Facebook, Inc.
Copyright © 2012,2015  Mozilla Foundation
Copyright © 2011  Codethink Limited
Copyright © 2008,2010  Nokia Corporation and/or its subsidiary(-ies)
Copyright © 2009  Keith Stribley
Copyright © 2011  Martin Hosken and SIL International
Copyright © 2007  Chris Wilson
Copyright © 2005,2006,2020,2021,2022,2023  Behdad Esfahbod
Copyright © 2004,2007,2008,2009,2010,2013,2021,2022,2023  Red Hat, Inc.
Copyright © 1998-2005  David Turner and Werner Lemberg
Copyright © 2016  Igalia S.L.
Copyright © 2022  Matthias Clasen
Copyright © 2018,2021  Khaled Hosny
Copyright © 2018,2019,2020  Adobe, Inc
Copyright © 2013-2015  Alexei Podtelezhnikov
```

### ICU

- License: `Unicode-3.0`, plus the third-party terms listed below
- Source: ICU (Chromium copy), commit `d578f2e8b7bd5938e21cfb6bf15c079e0aa5b738`, file `LICENSE`
- Copyright: main line below; the notices of the third-party parts are in full in the upstream `LICENSE`

```text
Copyright © 2016-2025 Unicode, Inc.
```

Third-party terms contained in the ICU `LICENSE`:

- ICU License, ICU 1.8.1 to ICU 57.1 (MIT-style): Copyright (c) 1995-2016 International Business Machines Corporation and others
- Chinese/Japanese Word Break Dictionary Data, `cjdict.txt`:
  - Google (BSD): Copyright (C) 2006-2008, Google Inc.
  - Libtabe (BSD-style): Copyright (c) 1999 TaBE Project; Copyright (c) 1999 Pai-Hsiang Hsiao; Copyright (c) 1999 Computer Systems and Communication Lab, Institute of Information Science, Academia Sinica; Copyright 1996 Chih-Hao Tsai @ Beckman Institute, University of Illinois
  - IPADIC (permissive notice of the Nara Institute of Science and Technology, with the ICOT Free Software conditions): Copyright 2000, 2001, 2002, 2003 Nara Institute of Science and Technology
- Lao Word Break Dictionary Data, `laodict.txt` (BSD-style): Copyright (C) 2016 and later: Unicode, Inc. and others; Copyright (c) 2015 International Business Machines Corporation and others; Copyright (C) 2013 Brian Eugene Wilson, Robert Martin Campbell
- Burmese Word Break Dictionary Data, `burmesedict.txt` (BSD): Copyright (c) 2014 International Business Machines Corporation and others; Copyright (c) 2013, LeRoy Benjamin Sharon
- Time Zone Database: public domain
- Google double-conversion (BSD): Copyright 2006-2011, the V8 project authors
- JSON parsing library, nlohmann/json (MIT): Copyright (c) 2013-2022 Niels Lohmann
- `install-sh` (MIT-style, build script): Copyright 1991 by the Massachusetts Institute of Technology
- `sorttable.js` (MIT, ICU4J only): Copyright (c) 1997-date Stuart Langridge
- `aclocal.m4` and `config.guess`: GPL with the Autoconf exception. They are build scripts of ICU4C and are not compiled into the WebAssembly binary.

### libjpeg-turbo

- License: `IJG`, `BSD-3-Clause` and `Zlib` (the SIMD source code only, which `third_party/libjpeg-turbo/BUILD.gn` does not compile for WebAssembly)
- Source: libjpeg-turbo (Chromium copy), commit `e14cbfaa85529d47f9f55b0f104a579c1061f9ad`, files `LICENSE.md` and `README.ijg`
- Copyright: the lines of the BSD part are below; for the IJG part see the upstream license file `README.ijg`. The required acknowledgement is above.

```text
Copyright (C)2009-2024 D. R. Commander.  All Rights Reserved.
Copyright (C)2015 Viktor Szathmáry.  All Rights Reserved.
```

### libpng

- License: `libpng-2.0`
- Source: libpng, commit `d5515b5b8be3901aac04e5bd8bd5c89f287bcd33`, file `LICENSE`

```text
Copyright (c) 1995-2026 The PNG Reference Library Authors.
Copyright (c) 2018-2026 Cosmin Truta.
Copyright (c) 2000-2002, 2004, 2006-2018 Glenn Randers-Pehrson.
Copyright (c) 1996-1997 Andreas Dilger.
Copyright (c) 1995-1996 Guy Eric Schalnat, Group 42, Inc.
```

### libwebp

- License: `BSD-3-Clause`
- Source: libwebp, commit `845d5476a866141ba35ac133f856fa62f0b7445f`, file `COPYING`

```text
Copyright (c) 2010, Google Inc. All rights reserved.
```

### zlib (Chromium fork)

- License: `Zlib`
- Source: Chromium `third_party/zlib`, commit `646b7f569718921d7d4b5b8e22572ff6c76f2596`, file `LICENSE`

```text
Copyright (C) 1995-2022 Jean-loup Gailly and Mark Adler
```

### Brotli

- License: `MIT`
- Source: Brotli, commit `6d03dfbedda1615c4cba1211f8d81735575209c8`, file `LICENSE`

```text
Copyright (c) 2009, 2010, 2013-2016 by the Brotli Authors.
```

### Wuffs

- License: `Apache-2.0`
- Source: Wuffs (C release mirror), commit `e3f919ccfe3ef542cfc983a82146070258fb57f8`, file `LICENSE`
- Copyright: see the upstream license file (it holds the unfilled Apache template) and the source file headers

### Noto Mono (embedded font)

- License: `OFL-1.1`
- Source: `modules/canvaskit/fonts/NotoMono-Regular.ttf` in the Skia repository, tag `canvaskit/0.42.0`; the license is stated in the font's own `name` table

```text
Copyright 2007 Google Inc. All Rights Reserved.
Noto is a trademark of Google Inc.
```

### Emscripten runtime

- License: `MIT` (chosen from the dual license MIT or NCSA)
- Source: Emscripten, file `LICENSE`; the toolchain comes from emsdk, commit `c69d433d8509c5c64564c2f0d054bf102a5cf67e`

```text
Copyright (c) 2010-2014 Emscripten authors, see AUTHORS file.
```

The Emscripten `LICENSE` also credits portions of Node.js in `src/library_path.js` (MIT): Copyright Joyent, Inc. and other Node contributors.

### musl

- License: `MIT`
- Source: musl as bundled with Emscripten (`system/lib/libc/musl`), file `COPYRIGHT`
- Copyright: main line below; authors and the permissively licensed third-party parts are listed in the upstream `COPYRIGHT`

```text
Copyright © 2005-2020 Rich Felker, et al.
```

### libc++, libc++abi and compiler-rt

- License: `Apache-2.0 WITH LLVM-exception`; legacy code is also under the dual University of Illinois (`NCSA`) / `MIT` license
- Source: LLVM project as bundled with Emscripten (files read at release 4.0.7), file `LICENSE.TXT` in each of `system/lib/libcxx`, `system/lib/libcxxabi` and `system/lib/compiler-rt` (read on 2026-12-31; all three have the same structure)
- Copyright (legacy license sections): see the upstream license files; each credits "the contributors listed in CREDITS.TXT"

### dlmalloc (Emscripten's default allocator)

- License: public domain dedication (`CC0-1.0`), as stated in the header of the source file
- Source: Emscripten, file `system/lib/dlmalloc.c` (read at release 4.0.7 on 2026-12-31); written by Doug Lea, version 2.8.6
- Copyright: none claimed; the file header releases the code to the public domain
