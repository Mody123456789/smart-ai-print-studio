# Smart AI Print Studio

تطبيق سطح مكتب لنظام Windows يجمع تجهيز وطباعة ومراقبة طابعات FDM ثلاثية الأبعاد في واجهة واحدة.

## المزايا

- استيراد النماذج وتجهيزها على منصة الطباعة ومعاينة المسارات والطبقات.
- إنشاء G-code باستخدام محرك OrcaSlicer.
- الاتصال بالطابعة والتحكم فيها عبر Marlin وUSB.
- عرض بيانات الطابعة ومراقبة الكاميرا باستخدام نموذج ONNX محلي.
- فحوصات قبل الطباعة لمشكلات هندسية وبعض عيوب المسارات.

## التقنيات

- الواجهة: React وTypeScript وVite وThree.js.
- التطبيق المكتبي والخادم المحلي: Python وFastAPI وPyWebView.
- التقطيع: OrcaSlicer.
- تحليل الكاميرا: OpenCV وONNX Runtime.

## رفع المشروع إلى GitHub على Windows

1. شغّل `upload_to_github.bat` بالنقر عليه مرتين من مجلد المشروع.
2. إذا كانت أدوات Git أو GitHub CLI أو Git LFS غير موجودة، سيحاول السكربت تثبيتها باستخدام `winget`. قد يطلب Windows موافقة على التثبيت أو إعادة تشغيل السكربت بعد انتهائه.
3. أكمل تسجيل الدخول في المتصفح باستخدام الكود الذي يعرضه GitHub CLI، إذا لم تكن مسجّلًا بالفعل.
4. اكتب اسم المستودع أو اضغط Enter لاستخدام `smart-ai-print-studio`، ثم اختر `P` للخاص أو `U` للعام. الضغط على Enter يجعل المستودع خاصًا.
5. انتظر رسالة `Upload finished` ورابط المستودع. السكربت لا يعرض النجاح إلا بعد مطابقة معرّف النسخة المحلية مع النسخة الموجودة على المستودع البعيد.

إذا لم يكن `winget` متاحًا، ثبّت [Git](https://git-scm.com/download/win) و[GitHub CLI](https://cli.github.com/) و[Git LFS](https://git-lfs.com/)، ثم شغّل الملف مرة أخرى. تسجيل الدخول يتم بأداة GitHub الرسمية، ولا يطلب السكربت كتابة كلمة المرور أو حفظ التوكن داخل المشروع.

يمكن تشغيل نفس الملف لاحقًا لرفع التعديلات. عند وجود `origin` يعرض السكربت وجهته وخصوصيته ويستخدمه مباشرةً؛ اختيار الاسم والخصوصية يظهر عند عدم وجود مستودع مرتبط فقط. إذا فشلت الشبكة بعد إنشاء الـcommit، أعد تشغيل الملف لإكمال الرفع. لا يستخدم السكربت force-push، ولن يستبدل تاريخ مستودع مختلف تلقائيًا.

## إعداد نسخة التطوير

المتطلبات: Windows، وPython 3.11، وNode.js متوافق مع Vite 5. لإنشاء بيئة Python وتثبيت حزم التشغيل المباشرة:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install fastapi "uvicorn[standard]" pywebview numpy opencv-python onnxruntime pyserial python-multipart
npm --prefix frontend ci
npm --prefix frontend run build
```

نزّل نموذج الكاميرا عند استنساخ المستودع باستخدام `git lfs install` ثم `git lfs pull`. مجلدات OrcaSlicer الثنائية والاعتماديات المضمّنة الكبيرة مستثناة من Git، ولذلك تحتاج نسخة جديدة من المستودع إلى استعادة المحرك وموارده:

- نزّل أرشيف Windows المحمول المحدد في [بيانات مصدر المحرك](docs/orca-runtime-provenance.json)، وافحص SHA-256، ثم فكّه بحيث يوجد `orca-slicer.exe` داخل `orca_runtime_v2.5.2/`.
- للحصول على ملفات تعريف الطابعات والموارد الأصلية، استنسخ مصدر OrcaSlicer إلى `.vendor/OrcaSlicer` بالإصدار المثبّت في [وثيقة Orca](docs/orca-fork.md). احتفظ بإشعاراته وتراخيصه الأصلية.

بعد إعداد الملفات المطلوبة، شغّل التطبيق المكتبي:

```powershell
.\.venv\Scripts\python.exe launcher\app.py
```

لتطوير الواجهة، شغّل الخادم المحلي باستخدام `.\.venv\Scripts\python.exe launcher\app.py --server`، ثم شغّل `npm --prefix frontend run dev` في نافذة ثانية. منفذ Vite المحدد في المشروع هو `3000`، والبروكسي موجّه إلى الخادم المحلي على المنفذ `8000`.

لإنشاء حزمة Windows، استخدم `scripts/build_desktop.py` بعد تثبيت PyInstaller؛ إعداد المثبّت موجود في `installer/`. راجع [الدليل التفصيلي](docs/SmartPrint_AI_Project_Overview.md) و[اتصال Marlin](docs/usb-marlin.md) للتفاصيل وحدود الميزات.

## هيكل المشروع

```text
frontend/       واجهة React وعارض النماذج والمسارات
backend/        الخادم المحلي والتقطيع والتحكم وتحليل الكاميرا
launcher/       تشغيل نافذة التطبيق والخادم
assets/         الهوية البصرية ونموذج الكاميرا
scripts/        البناء والتحقق وسكربت الرفع
tests/          اختبارات Python
installer/      إعداد مثبّت Windows
patches/        تعديلات وتجارب التكامل مع Orca
docs/           وثائق المشروع
```

## الملفات الكبيرة والخصوصية

ملف نموذج الكاميرا `assets/models/obico/model-weights.onnx` يُرفع باستخدام Git LFS؛ حجم الملف نحو 193 MiB. GitHub يمنع الملفات الأكبر من 100 MiB في Git العادي، وتخزين وتنزيل LFS له حصة منفصلة؛ راجع [حدود الملفات](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github) و[استهلاك Git LFS](https://docs.github.com/en/billing/concepts/product-billing/git-lfs). راجع مصدر النموذج وشروط مشاركته قبل نشر المستودع للعامة.

يستثني `.gitignore` ملفات البناء والنسخ المجمّعة، ومجلدات OrcaSlicer الثنائية الكبيرة، وبيانات الطباعة المحلية في `uploads/`، ونتائج التحقق المولّدة، والبيئات المؤقتة. تبقى ملفات الشيفرة والاختبارات والوثائق والملفات المصدرية متاحة للرفع.

## اختبار سكربت الرفع

```powershell
python -m unittest discover -s tests -p test_github_upload.py -v
```

تستخدم هذه الاختبارات Git فعليًا مع مستودعات محلية مؤقتة وبديل لأوامر GitHub؛ لا ترفع ملفات إلى الإنترنت ولا تفتح تسجيل دخول حقيقيًا. وهي تغطي مسارات الرفع وإعادة المحاولة وLFS، ولا تقيس دقة نموذج الكاميرا أو أداء الطباعة الفعلية.

## الوثائق

- [نظرة عامة ودليل المشروع](docs/SmartPrint_AI_Project_Overview.md)
- [مفاهيم الذكاء الاصطناعي وإنترنت الأشياء](Capstone_AI_IoT_Concepts.md)
- [نسخة عربية من مفاهيم المشروع](Capstone_AI_IoT_Concepts_AR.md)
