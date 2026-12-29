FROM ubuntu:24.04 AS desktop
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    xvfb xauth dbus-x11 xfwm4 xdotool wmctrl xclip at-spi2-core python3-pyatspi python3-pil \
    python3-xlib python3-tk gir1.2-gtk-3.0 libatk-adaptor fonts-liberation fonts-dejavu-core \
    libasound2t64 libcups2t64 libgbm1 libnss3 libxss1 unzip xz-utils librsvg2-common adwaita-icon-theme \
    libvulkan1 libreoffice-calc libreoffice-gtk3 gnucash && rm -rf /var/lib/apt/lists/* \
    && useradd -m -s /bin/bash user
ENV DISPLAY=:99 LANG=C.UTF-8 GTK_MODULES=gail:atk-bridge ACCESSIBILITY_ENABLED=1
WORKDIR /bench

FROM desktop AS unpack
COPY electron.zip chrome.zip node.tar.xz src.tgz /tmp/
COPY env /env
COPY prepare.py .
RUN python3 prepare.py

FROM desktop AS grade
COPY --chmod=644 --from=unpack /env/artifacts/grader/grade.py /grade/grade.py
COPY --from=unpack /env/artifacts/taskpack /grade/trycua
COPY --from=unpack /bench/runtime/node/bin/node /usr/local/bin/
WORKDIR /grade/trial
RUN chmod 755 /grade && chown user . ..
USER user
ENTRYPOINT ["sh","-ec","tar xf - && python3 /grade/grade.py \"$@\" >&2 && cat /grade/result.json","grade"]

FROM desktop AS trial
COPY --from=unpack /bench /bench
COPY --from=unpack /etc/opt /etc/opt
RUN chmod 644 /bench/devtools_hook.js
COPY --chmod=644 bridge.py boot.sh ./
USER user
ENTRYPOINT ["dbus-run-session","--","sh","boot.sh"]
