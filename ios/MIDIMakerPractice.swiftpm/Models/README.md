# Core ML models (not checked in)

The stem split test screen looks here for `HTDemucs6s_fp16.mlpackage` and
`HTDemucs6s_fp32.mlpackage` (74 MB and 147 MB). They are too big for git.
Make them with `ios/tools/convert_htdemucs6s.py` and copy them into this folder before building.

Song making also needs `Transkun_fp16.mlpackage`, `Transkun_fp32.mlpackage` and `Transkun_aux.f32`
(`ios/tools/convert_transkun.py`), and for guitar songs `Guitar_fp32.mlpackage` and `Guitar_aux.f32`
(`ios/tools/convert_guitar.py`). Without the guitar model, guitar songs get the piano one.
