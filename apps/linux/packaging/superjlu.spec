Name:           superjlu-atlas
Version:        %{app_version}
Release:        1%{?dist}
Summary:        SuperJLU desktop application
License:        MIT
URL:            https://github.com/sweetcornna/SuperJLU-atlas
Requires:       glib2 >= 2.80
Requires:       gtk4 >= 4.12
Requires:       webkitgtk6.0 >= 2.42
Requires:       libsecret
Requires:       glib-networking
Requires:       tzdata
Recommends:     gnome-keyring
%global debug_package %{nil}

%description
SuperJLU provides course schedules, exams, grades and campus announcements.

%install
mkdir -p "%{buildroot}"
cp -a "%{stage_dir}/." "%{buildroot}/"

%files
/usr/bin/superjlu
/usr/share/applications/io.github.sweetcornna.SuperJLU.desktop
/usr/share/metainfo/io.github.sweetcornna.SuperJLU.metainfo.xml
/usr/share/icons/hicolor/256x256/apps/io.github.sweetcornna.SuperJLU.png
/usr/share/superjlu/version
