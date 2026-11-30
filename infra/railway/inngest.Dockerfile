FROM inngest/inngest:v1.44.0@sha256:d5365a31f8bf504dc2d54ddd114fcdc1a0413f8b57a450365c095ab6234ad8c2
COPY --chmod=0555 infra/railway/inngest-start.sh /usr/local/bin/inngest-start.sh
CMD ["bash", "/usr/local/bin/inngest-start.sh"]
